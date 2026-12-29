import { handle } from './core.mjs'
Deno.serve(req => handle(req,Deno.env.toObject()))
