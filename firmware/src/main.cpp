#include <Arduino.h>
#include <ArduinoJson.h>
#include <WiFi.h>
#include <WiFiUdp.h>
#include <Preferences.h>
#include <esp_task_wdt.h>
#include <mbedtls/md.h>
#include <sys/time.h>

#ifdef NEXUS_BRIDGE
#include <mqtt_client.h>
#include <atomic>
static const char *role = "gateway";
#else
#include <Wire.h>
#include <U8g2lib.h>
static const char *role = "oled";
#endif

static Preferences nv;
static JsonDocument cfg;
static WiFiUDP udp;
static constexpr int port = 42610;
static uint32_t retryAt;
static bool due(uint32_t target) { return int32_t(millis() - target) >= 0; }
static bool clockReady() { return time(nullptr) > 1700000000; }
static String encode(JsonVariantConst doc) {
  String s;
  serializeJson(doc, s);
  return s;
}
static String uid() {
  uint8_t bytes[16];
  esp_fill_random(bytes, sizeof bytes);
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  String s;
  for (int i = 0; i < 16; i++) {
    if (i == 4 || i == 6 || i == 8 || i == 10) s += '-';
    char hex[3];
    snprintf(hex, sizeof hex, "%02x", bytes[i]);
    s += hex;
  }
  return s;
}
static bool uuid(const String &s) {
  if (s.length() != 36) return false;
  for (int i = 0; i < 36; i++) {
    if (i == 8 || i == 13 || i == 18 || i == 23) {
      if (s[i] != '-') return false;
    } else if (!isxdigit(s[i])) return false;
  }
  return true;
}
static bool configured(const String &value) {
  if (deserializeJson(cfg, value) || cfg["role"].as<String>() != role || !uuid(cfg["device"] | String("")) ||
      !(cfg["lan"] | String("")).length() || (cfg["lanPass"] | String("")).length() < 12 ||
      (cfg["secret"] | String("")).length() < 32) return false;
#ifdef NEXUS_BRIDGE
  for (const char *k : {"phone","phonePass","broker","mqttUser","mqttPass","ca"})
    if (!(cfg[k] | String("")).length()) return false;
  if (!(cfg["ca"] | String("")).startsWith("-----BEGIN CERTIFICATE-----")) return false;
#endif
  return true;
}
// First setup is USB-only. No credentials, console echo or provisioning service on Wi-Fi.
static void provision() {
  nv.begin(role, false);
  if (configured(nv.getString("setup", ""))) return;
  Serial.setTimeout(3500);
  while (true) {
    Serial.printf("NEXUS-SETUP %s\n", role);
    if (Serial.available()) {
      String value = Serial.readStringUntil('\n');
      if (value.length() < 3800 && configured(value) && nv.putString("setup",value) == value.length()) {
        Serial.println("NEXUS-SAVED");
        return;
      }
      Serial.println("NEXUS-INVALID");
    }
    delay(250);
  }
}
// Signed request/reply on a dedicated WPA2 LAN. The display chooses a fresh nonce per poll.
static bool mac(const uint8_t *buf, size_t n, uint8_t out[32]) {
  const char *key = cfg["secret"];
  return mbedtls_md_hmac(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256),
    reinterpret_cast<const uint8_t*>(key), strlen(key), buf, n, out) == 0;
}
static void sendLocal(IPAddress ip, JsonDocument &doc) {
  doc["device"] = cfg["device"];
  String msg = encode(doc);
  uint8_t tag[32];
  const uint8_t *buf = reinterpret_cast<const uint8_t*>(msg.c_str());
  if (msg.length() > 1150 || !mac(buf,msg.length(),tag) || !udp.beginPacket(ip,port)) return;
  udp.write(tag,32);
  udp.write(buf,msg.length());
  udp.endPacket();
}
static bool receiveLocal(JsonDocument &doc) {
  int size = udp.parsePacket();
  if (!size) return false;
  if (size <= 32 || size > 1182) { udp.flush(); return false; }
  static uint8_t packet[1182];
  uint8_t tag[32], diff = 0;
  if (udp.read(packet,size) != size || !mac(packet+32,size-32,tag)) return false;
  for (int i=0;i<32;i++) diff |= packet[i]^tag[i];
  return !diff && !deserializeJson(doc,static_cast<const uint8_t*>(packet+32),size-32,
    DeserializationOption::NestingLimit(5)) && doc["device"].as<String>() == cfg["device"].as<String>();
}
static bool validScreen(JsonVariantConst p) {
  String mode = p["mode"] | String("");
  String zone = p["timezone"] | String("");
  String text = p["text"] | String("");
  if (p.size()!=7 || !p["revision"].is<int>() || p["revision"].as<int>() < 1 ||
      !p["animation"].is<bool>() || !p["text"].is<const char*>() ||
      !p["brightness"].is<int>() || p["brightness"]<1 || p["brightness"]>100 ||
      !p["interval"].is<int>() || p["interval"]<1 || p["interval"]>60 ||
      (zone!="Asia/Bishkek" && zone!="Asia/Almaty" && zone!="Europe/Moscow" && zone!="UTC") ||
      (mode!="clock" && mode!="message" && mode!="sleep" && mode!="cycle" && mode!="system" && mode!="telemetry") ||
      (mode=="message") != (text.length()>0)) return false;
  int chars=0;
  for (size_t i=0;i<text.length();i++) {
    uint8_t b=text[i];
    if (++chars>40) return false;
    if (b>=32 && b<=126) continue;
    if ((b!=0xd0 && b!=0xd1) || ++i>=text.length()) return false;
    uint8_t c=text[i];
    if (b==0xd0 ? (c!=0x81 && (c<0x90 || c>0xbf)) : (c!=0x91 && (c<0x80 || c>0x8f))) return false;
  }
  return true;
}
#ifdef NEXUS_BRIDGE
static esp_mqtt_client_handle_t mqtt;
static std::atomic<bool> online{false}, broken{false};
static String root, sessionId, willTopic, willBody, clientId, displayMode="unknown";
static uint32_t nextHeartbeat, nextReport, nextStart, lastPoll;
static JsonDocument pending;
static int64_t expires;
struct Message { char data[1025]; bool display; };
static QueueHandle_t queueIn;
static int64_t utcMs() {
  timeval tv;
  gettimeofday(&tv,nullptr);
  return int64_t(tv.tv_sec)*1000+tv.tv_usec/1000;
}
static int64_t parseUTC(const char *stamp) {
  if (!stamp || strlen(stamp)!=24 || stamp[19]!='.' || stamp[23]!='Z') return 0;
  tm t{};
  if (strptime(stamp,"%Y-%m-%dT%H:%M:%S",&t)!=stamp+19) return 0;
  for (int i=20;i<23;i++) if (!isdigit(stamp[i])) return 0;
  return int64_t(mktime(&t))*1000+atoi(stamp+20); // TZ configured to UTC
}
static void envelope(JsonDocument &doc) {
  time_t t=time(nullptr);
  tm now;
  gmtime_r(&t,&now);
  char stamp[24];
  strftime(stamp,sizeof stamp,"%Y-%m-%dT%H:%M:%SZ",&now);
  doc["schemaVersion"]=1;
  doc["deviceId"]=cfg["device"];
  doc["messageId"]=uid();
  doc["timestamp"]=stamp;
}
static void publish(const char *suffix, JsonDocument &doc, int qos, bool retain=false) {
  if (!online) return;
  const String body=encode(doc);
  if (esp_mqtt_client_enqueue(mqtt,(root+suffix).c_str(),body.c_str(),body.length(),qos,retain,true)<0)
    broken=true;
}
static void heartbeat(JsonDocument &doc,bool up) {
  envelope(doc);
  doc["sessionId"]=sessionId;
  doc["online"]=up;
  doc["heartbeatSeconds"]=20;
}
static void ack(JsonDocument &job,const char *result) {
  JsonDocument d;
  envelope(d);
  d["commandId"]=job["commandId"];
  d["status"]=result;
  if (job["payload"]["revision"].is<int>()) d["revision"]=job["payload"]["revision"];
  publish("ack",d,1);
}
static void mqttEvent(void*,esp_event_base_t,int32_t code,void *data) {
  auto e=static_cast<esp_mqtt_event_handle_t>(data);
  if (code==MQTT_EVENT_CONNECTED) {
    if (esp_mqtt_client_subscribe(e->client,(root+"command").c_str(),1)<0 ||
        esp_mqtt_client_subscribe(e->client,(root+"display").c_str(),1)<0) broken=true;
    else online=true;
  } else if (code==MQTT_EVENT_DISCONNECTED || code==MQTT_EVENT_ERROR) {
    online=false; broken=true;
  } else if (code==MQTT_EVENT_DATA && !e->retain && !e->current_data_offset && e->data_len>0 &&
             e->total_data_len==e->data_len && e->data_len<=1024 && e->topic && e->topic_len<100) {
    String path(e->topic,e->topic_len);
    Message msg{};
    msg.display=path==root+"display";
    if (!msg.display && path!=root+"command") return;
    memcpy(msg.data,e->data,e->data_len);
    xQueueSend(queueIn,&msg,0);
  }
}
static void startMQTT() {
  sessionId=uid();
  JsonDocument will;
  heartbeat(will,false);
  willTopic=root+"status";
  willBody=encode(will);
  esp_mqtt_client_config_t opts{};
  opts.host=cfg["broker"].as<const char*>();
  opts.port=8883;
  opts.transport=MQTT_TRANSPORT_OVER_SSL;
  opts.cert_pem=cfg["ca"].as<const char*>();
  opts.username=cfg["mqttUser"].as<const char*>();
  opts.password=cfg["mqttPass"].as<const char*>();
  opts.client_id=clientId.c_str();
  opts.lwt_topic=willTopic.c_str();
  opts.lwt_msg=willBody.c_str();
  opts.lwt_retain=1; opts.lwt_qos=1; opts.keepalive=20;
  opts.disable_auto_reconnect=true;
  opts.buffer_size=2048;
  opts.network_timeout_ms=5000;
  nextHeartbeat=nextReport=millis();
  mqtt=esp_mqtt_client_init(&opts);
  if (!mqtt || esp_mqtt_client_register_event(mqtt,MQTT_EVENT_ANY,mqttEvent,nullptr)!=ESP_OK ||
      esp_mqtt_client_start(mqtt)!=ESP_OK) broken=true;
}
static void command() {
  static Message msg;
  if (!xQueueReceive(queueIn,&msg,0)) return;
  JsonDocument job;
  if (deserializeJson(job,static_cast<const char*>(msg.data),DeserializationOption::NestingLimit(4)) ||
      job["schemaVersion"].as<int>()!=1 || job["deviceId"].as<String>()!=cfg["device"].as<String>() ||
      !uuid(job["commandId"]|String("")) || job.size()!=7) return;
  int64_t now=utcMs(),created=parseUTC(job["timestamp"]),end=parseUTC(job["expiresAt"]);
  if (!created || now>=end || created>now+10000 || end<=created || end-created>30000) return;
  if (!msg.display && job["type"]=="device.ping" && job["payload"].is<JsonObject>() && !job["payload"].size()) {
    ack(job,"completed"); return;
  }
  if (!msg.display || job["type"].as<String>()!="display.apply" || !validScreen(job["payload"])) {
    ack(job,"rejected"); return;
  }
  if (pending.size() && pending["commandId"].as<String>()!=job["commandId"].as<String>()) { ack(job,"rejected"); return; }
  pending.set(job);
  expires=end;
  ack(job,"accepted");
}
static void bridgeLoop() {
  if (broken) {
    if (mqtt) esp_mqtt_client_destroy(mqtt);
    mqtt=nullptr; broken=false; online=false;
    xQueueReset(queueIn);
    nextStart=millis()+5000+(esp_random()%3000);
  }
  if (!mqtt && WiFi.isConnected() && clockReady() && due(nextStart)) startMQTT();
  if (pending.size() && utcMs()>=expires) pending.clear();
  if (online) {
    command();
    if (due(nextHeartbeat)) {
      JsonDocument d;
      heartbeat(d,true);publish("status",d,1,true);nextHeartbeat=millis()+20000;
    }
    if (due(nextReport)) {
      JsonDocument d;
      envelope(d);d["online"]=true;d["sessionId"]=sessionId;
      d["rssi"]=WiFi.RSSI();d["freeHeap"]=ESP.getFreeHeap();
      d["firmwareVersion"]="1.0.0";d["uptimeSeconds"]=esp_timer_get_time()/1000000;
      d["displayMode"]=lastPoll && millis()-lastPoll<5000?displayMode:"unknown";
      publish("telemetry",d,0);nextReport=millis()+60000;
    }
  }
  JsonDocument poll;
  if (!receiveLocal(poll) || poll["op"].as<String>()!="poll" || !uuid(poll["nonce"]|String(""))) return;
  const auto peer=udp.remoteIP();
  if (peer[0]!=192 || peer[1]!=168 || peer[2]!=47 || udp.remotePort()!=port) return;
  lastPoll=millis();
  displayMode=poll["mode"]|String("unknown");
  if (pending.size() && online && poll["id"].as<String>()==pending["commandId"].as<String>() &&
      poll["revision"].as<int>()==pending["payload"]["revision"].as<int>() &&
      (poll["result"]=="completed" || poll["result"]=="failed" || poll["result"]=="rejected")) {
    ack(pending,poll["result"]);pending.clear();
  }
  JsonDocument reply;
  reply["op"]="state";reply["nonce"]=poll["nonce"];
  reply["utc"]=clockReady()?time(nullptr):0;reply["online"]=online.load();
  reply["rssi"]=WiFi.RSSI();reply["heap"]=ESP.getFreeHeap();
  if (pending.size() && online && expires-utcMs()>1200) {
    reply["screen"]=pending["payload"];reply["id"]=pending["commandId"];
  }
  sendLocal(peer,reply);
}
#else
static U8G2_SSD1306_128X64_NONAME_F_HW_I2C oled(U8G2_R0,U8X8_PIN_NONE,22,21);
static JsonDocument applied;
static String challenge, ackId, ackResult;
static int ackVersion;
static bool connected;
static uint32_t nextPoll,nextDraw,lastReply;
static int rssi;
static uint32_t heap;
static bool present() {
  Wire.beginTransmission(0x3c);
  return Wire.endTransmission()==0;
}
static String modeNow() { return applied["screen"]["mode"] | String("clock"); }
static bool draw() {
  if (!present()) return false;
  JsonVariantConst p=applied["screen"];
  String mode=modeNow();
  oled.setPowerSave(mode=="sleep");
  if (mode=="sleep") return present();
  oled.setContrast((p["brightness"]|75)*255/100);
  oled.clearBuffer();
  oled.setFont(u8g2_font_6x12_t_cyrillic);
  const bool fresh=lastReply && millis()-lastReply<5000;
  if (mode=="cycle") {
    const char *modes[]={"clock","system","telemetry"};
    mode=modes[(millis()/1000/(p["interval"]|5))%3];
  }
  String a,b;
  if (mode=="message") {
    String msg=p["text"]|String("");
    size_t pos=0;
    for (int i=0; i<20 && pos<msg.length(); i++) pos+=uint8_t(msg[pos])<128?1:2;
    a=msg.substring(0,pos);b=msg.substring(pos);
  } else if (mode=="system") {
    a="NEXUS LINK";b=!fresh?"NO GATEWAY":connected?"GATEWAY ONLINE":"LOCAL ONLY";
  } else if (mode=="telemetry") {
    a=fresh?"RSSI "+String(rssi)+" dBm":"RSSI --";
    b=fresh?"HEAP "+String(heap)+" B":"HEAP --";
  } else if (clockReady()) {
    const String tz=p["timezone"]|String("Asia/Bishkek");
    const time_t local=time(nullptr)+(tz=="UTC"?0:tz=="Europe/Moscow"?3:tz=="Asia/Almaty"?5:6)*3600;
    tm t;
    gmtime_r(&local,&t);
    char t1[16],t2[16];
    strftime(t1,sizeof t1,"%H:%M:%S",&t);
    strftime(t2,sizeof t2,"%d.%m.%Y",&t);
    a=t1;b=t2;
  } else { a="--:--:--"; b="WAITING FOR TIME"; }
  if (!fresh || !connected) oled.drawUTF8(0,10,fresh?"LOCAL":"OFFLINE");
  oled.drawUTF8(max(0,(128-int(oled.getUTF8Width(a.c_str())))/2),27,a.c_str());
  oled.drawUTF8(max(0,(128-int(oled.getUTF8Width(b.c_str())))/2),43,b.c_str());
  if (p["animation"]==true) oled.drawBox(((time(nullptr)%31)*4),60,4,2);
  oled.sendBuffer();
  return present();
}
static void applyScreen(JsonDocument &packet) {
  ackId=packet["id"]|String("");
  ackVersion=packet["screen"]["revision"]|0;
  ackResult="rejected";
  if (!uuid(ackId) || !validScreen(packet["screen"])) return;
  int previous=applied["screen"]["revision"]|0;
  if (ackVersion<previous) return;
  if (ackVersion==previous) {
    if (ackId==applied["id"]) ackResult=present()?"completed":"failed";
    return;
  }
  JsonDocument backup;
  backup.set(applied);
  applied["id"]=ackId;
  applied["screen"]=packet["screen"];
  String data=encode(applied);
  if (!draw() || nv.putString("applied",data)!=data.length()) {
    applied.set(backup);
    draw();
    ackResult="failed";
  } else ackResult="completed";
}
static void displayLoop() {
  if (due(nextDraw)) { draw();nextDraw=millis()+1000; }
  if (!WiFi.isConnected()) return;
  if (due(nextPoll)) {
    JsonDocument req;
    req["op"]="poll";challenge=uid();req["nonce"]=challenge;req["mode"]=modeNow();
    if (ackId.length()) {req["id"]=ackId;req["revision"]=ackVersion;req["result"]=ackResult;}
    sendLocal(WiFi.gatewayIP(),req);
    nextPoll=millis()+1000;
  }
  JsonDocument reply;
  if (!receiveLocal(reply) || udp.remoteIP()!=WiFi.gatewayIP() || reply["op"].as<String>()!="state" ||
      !challenge.length() || reply["nonce"].as<String>()!=challenge || due(nextPoll)) return;
  challenge="";
  lastReply=millis();
  connected=reply["online"]|false;rssi=reply["rssi"]|0;heap=reply["heap"]|0U;
  time_t now=reply["utc"]|0L;
  if (now>1700000000 && labs(time(nullptr)-now)>1) {
    timeval tv{now,0};
    settimeofday(&tv,nullptr);
  }
  if (reply["screen"].is<JsonObject>()) applyScreen(reply);
}
#endif

void setup() {
  Serial.begin(115200);
  provision();
  WiFi.persistent(false);
  WiFi.setAutoReconnect(true);
#ifdef NEXUS_BRIDGE
  WiFi.mode(WIFI_AP_STA);
  const IPAddress ip(192,168,47,1);
  if (!WiFi.softAPConfig(ip,ip,IPAddress(255,255,255,0)) ||
      !WiFi.softAP(cfg["lan"].as<const char*>(),cfg["lanPass"].as<const char*>(),1,false,1)) ESP.restart();
  root="nexus/v1/devices/"+cfg["device"].as<String>()+"/";
  clientId="node-"+cfg["device"].as<String>();
  queueIn=xQueueCreate(3,sizeof(Message));
  if (!queueIn) ESP.restart();
  WiFi.begin(cfg["phone"].as<const char*>(),cfg["phonePass"].as<const char*>());
  configTime(0,0,"pool.ntp.org","time.google.com");
#else
  WiFi.mode(WIFI_STA);
  WiFi.begin(cfg["lan"].as<const char*>(),cfg["lanPass"].as<const char*>());
  Wire.begin(21,22);
  oled.setI2CAddress(0x3c<<1);
  oled.begin();
  if (deserializeJson(applied,nv.getString("applied","{}")) || !validScreen(applied["screen"])) applied.clear();
#endif
  if (!udp.begin(port)) ESP.restart();
  retryAt=millis()+20000;
  esp_task_wdt_init(15,true);
  esp_task_wdt_add(nullptr);
}
void loop() {
  esp_task_wdt_reset();
  if (!WiFi.isConnected() && due(retryAt)) {
    WiFi.reconnect();
    retryAt=millis()+20000;
  }
#ifdef NEXUS_BRIDGE
  bridgeLoop();
#else
  displayLoop();
#endif
  delay(10);
}
