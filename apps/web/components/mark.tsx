export function Mark() {
  return (
    <span className="brand">
      <svg aria-hidden="true" viewBox="0 0 40 40" width="36" height="36">
        <path fill="#00d9ff" d="M2 33V7h6l19 19v7h-6L8 20v13z" />
        <path fill="#e6edf7" d="M13 7h6l13 13V7h6v26h-6L13 14z" />
      </svg>
      NEXUS <b>OS</b>
    </span>
  )
}

export function Core() {
  const pins = Array.from({ length: 14 }, (_, i) => i)
  return (
    <svg className="core" aria-hidden="true" viewBox="0 0 480 260" fill="none">
      <defs>
        <radialGradient id="a">
          <stop stopColor="#00d9ff" stopOpacity=".24" />
          <stop offset="1" stopColor="#064e99" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="b" x2=".85" y2="1">
          <stop stopColor="#1b7796" />
          <stop offset=".49" stopColor="#073459" />
          <stop offset="1" stopColor="#07214b" />
        </linearGradient>
        <linearGradient id="d">
          <stop stopColor="#0889b7" />
          <stop offset=".49" stopColor="#00d9ff" />
          <stop offset=".51" stopColor="#007697" />
          <stop offset="1" stopColor="#084788" />
        </linearGradient>
        <pattern id="g" width="48" height="24" patternUnits="userSpaceOnUse">
          <path d="M0 0 48 24M48 0 0 24" stroke="#399ec5" strokeWidth=".6" opacity=".32" />
        </pattern>
        <g id="plate">
          <path d="M-111 0V9L0 65 111 9V0" fill="#041a33" stroke="#008cc6" />
          <path d="M-111 0 0-56 111 0 0 56Z" fill="url(#b)" stroke="#34daff" />
          <path d="M-96 0 0-48 96 0 0 48Z" stroke="#5be7ff" strokeOpacity=".56" />
          {pins.map((i) => (
            <path d={`M${i * 7 - 100} ${10 + i * 3.54}v4m${200 - i * 14} -4v4`} stroke="#50dbff" key={i} />
          ))}
        </g>
        <g id="tracks" stroke="#00bce6">
          {pins.slice(0, 6).map((i) => (
            <path key={i} opacity={1 - i * 0.12} d={`M-65 ${i * 8}l-75 38h-${12 + i * 12}l-66 33`} />
          ))}
          <circle cx="-152" cy="38" r="3" fill="#45eaff" />
          <circle cx="-218" cy="71" r="2" fill="#45eaff" />
          <path d="M-46 -6 -128 -47h-48l-38 -19m30 19h-54m128 44 -52 -26h-90" />
          <circle cx="-176" cy="-47" r="2" fill="#45eaff" />
        </g>
      </defs>
      <rect width="480" height="260" fill="url(#g)" />
      <ellipse cx="249" cy="140" rx="238" ry="145" fill="url(#a)" />
      <g transform="translate(252 139)">
        <use href="#tracks" />
        <use href="#tracks" transform="scale(-1,1)" />
        <path d="M-154 19 0-58 154 19 0 96Z" stroke="#1ea5df" strokeDasharray="4 6" />
        <use href="#plate" y="29" opacity=".76" />
        <use href="#plate" y="10" />
        <path d="M-109 0 0 55 109 0V-21L0 34 -109 -21Z" fill="url(#d)" opacity=".78" />
        <use href="#plate" y="-20" />
        <path d="M-78 -20 0-59 78-20 0 19Z" fill="#03182d" stroke="#4beaff" />
        <path d="M-78 -20 0-59 78-20 0 19Z" fill="url(#a)" />
        <g transform="matrix(1.5 .75 -1.5 .75 0 -49)">
          <path d="M4 32V8h6l18 18v6h-6L10 20v12Z" fill="#2ce9ff" />
          <path d="M13 8h6l12 12V8h6v24h-6L13 14Z" fill="white" />
        </g>
        {[-111, 0, 111].map((x) => (
          <path
            key={x}
            d={`M${x} ${x === 0 ? 86 : 30}v-138`}
            stroke="#00d9ff"
            opacity=".6"
            strokeDasharray="2 6"
          />
        ))}
      </g>
    </svg>
  )
}
