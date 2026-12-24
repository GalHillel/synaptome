import type { ProofTask } from '../trial-tasks.ts';

export interface MixedTask extends ProofTask { type: 'understand' | 'fix' | 'build' | 'operate' | 'repeat' | 'simple'; language: string; solution: Record<string, string> }

export const js = (body: string): string =>
  `const fs0=require('fs');const at=(f)=>require('url').pathToFileURL(require('path').resolve(f)).href;const read=(f)=>fs0.readFileSync(f,'utf8').replace(/\\r/g,'');const fail=(m)=>{console.error(m);process.exit(1)};const plain=(v)=>Array.isArray(v)?v.map(plain):v&&typeof v==='object'&&[null,Object.prototype].includes(Object.getPrototypeOf(v))?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:1).map(([k,x])=>[k,plain(x)])):v;const eq=(a,b)=>{const x=JSON.stringify(plain(a)),y=JSON.stringify(plain(b));if(x!==y)fail('got '+x+' instead of '+y)};(async()=>{${body}process.exit(0)})().catch((e)=>fail(e.stack))`;

export const py = (code: string): string =>
  js(`for(const p of ['python3','python']){const r=require('child_process').spawnSync(p,['-c',${JSON.stringify(code)}],{encoding:'utf8'});if(r.error||r.status===9009)continue;if(r.status!==0)fail(r.stderr);process.exit(0)}fail('no python');`);
