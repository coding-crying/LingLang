import type {ResolvedProviders} from './provider-config.js';

export function providerPolicy(env:NodeJS.ProcessEnv=process.env):'user'|'deployment' {
 const policy=env.LINGLANG_PROVIDER_POLICY ?? 'user';
 if(policy!=='user' && policy!=='deployment') throw Error('LINGLANG_PROVIDER_POLICY must be user or deployment');
 return policy;
}
export function assertProvidersEditable(env:NodeJS.ProcessEnv=process.env):void {
 if(providerPolicy(env)==='deployment') throw Error('Provider configuration is locked by deployment');
}
/** Server-only: includes secrets. Never return this bundle from dashboard GET. */
export function deploymentProviders(env:NodeJS.ProcessEnv=process.env):ResolvedProviders|null {
 if(providerPolicy(env)==='user') return null;
 if(env.SERVICE_MODE==='gemini') return {realtimeEnabled:true};
 const component=(name:'LLM'|'STT'|'TTS')=>{
  const baseUrl=env[`LINGLANG_${name}_URL`];
  const model=env[`LINGLANG_${name}_MODEL`];
  if(!baseUrl || !model) throw Error(`Deployment requires LINGLANG_${name}_URL and LINGLANG_${name}_MODEL`);
  const url=new URL(baseUrl);
  if(!['http:','https:'].includes(url.protocol) || url.username || url.password) throw Error(`Invalid deployment ${name} URL`);
  return {baseUrl,model,apiKey:env[`LINGLANG_${name}_API_KEY`] || '',...(name==='TTS'?{voice:env.LINGLANG_TTS_VOICE || 'alloy',vendor:'openai' as const}:{})};
 };
 const extraBody=llmExtraBody(env);
 return {realtimeEnabled:false,llm:{...component('LLM'),...(extraBody?{extraBody}:{})},stt:component('STT'),tts:component('TTS')};
}

/** Optional JSON object merged into every chat-completion body sent to the
 * deployment LLM (e.g. {"chat_template_kwargs":{"enable_thinking":false}} to
 * turn reasoning off on llama.cpp/vLLM). Server-side configuration only. */
export function llmExtraBody(env:NodeJS.ProcessEnv=process.env):Record<string,unknown>|undefined {
 const raw=env.LINGLANG_LLM_EXTRA_BODY;
 if(!raw) return undefined;
 let value:unknown;
 try { value=JSON.parse(raw); } catch { throw Error('LINGLANG_LLM_EXTRA_BODY must be a JSON object'); }
 if(!value || typeof value!=='object' || Array.isArray(value)) throw Error('LINGLANG_LLM_EXTRA_BODY must be a JSON object');
 for(const k of ['model','messages','stream','tools']) if(k in (value as object)) throw Error(`LINGLANG_LLM_EXTRA_BODY may not override ${k}`);
 return value as Record<string,unknown>;
}
