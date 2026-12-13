import { afterEach } from 'vitest';

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AgentRun } from '@/agent/types';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});
export async function fixture(mode = 'normal') {
  const cwd = await mkdtemp(join(tmpdir(), 'bridge-protocol-'));
  const path = join(cwd, 'fake.cjs');
  const binary = process.platform === 'win32' ? join(cwd, 'fake.cmd') : path;
  const log = join(cwd, 'requests');
  cleanup.push(() => rm(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  if (binary !== path)
    await writeFile(binary, '@echo off\r\n"' + process.execPath + '" "' + path + '" %*\r\n');
  await writeFile(
    path,
    `#!${process.execPath}
const mode=${JSON.stringify(mode)};
const log=${JSON.stringify(log)};
const send=obj=>console.log(JSON.stringify(obj));
const rec=req=>require("node:fs").appendFileSync(log,JSON.stringify(req)+"\\n");
rec({argv:process.argv.slice(2),home:process.env.CODEX_HOME,profile:process.env.LARK_CHANNEL_PROFILE});
const configOptions=[{id:"model",category:"model",currentValue:"alpha",options:[{value:"alpha"},{value:"beta"}]},{id:"thinking",category:"thought_level",currentValue:"low",options:[{value:"low"},{value:"high"}]}];
if(mode==='approval')configOptions.push({id:'agent-mode',category:'mode',currentValue:'default'});
if(process.argv.includes('models')||process.argv.includes('list'))process.exit(0);
let prompt;
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const req=JSON.parse(line);rec(req);
 const {method,id,params:p}=req;
 const reply=result=>send({id,result});
 const threadId="thread1";
 const update=update=>send({method:"session/update",params:{sessionId:threadId,update}});
 if(method==="initialize")return reply({protocolVersion:1,agentCapabilities:{loadSession:true,promptCapabilities:{image:true}}});
 if(method==="model/list")return reply({data:[{model:p.cursor?"beta":"alpha",supportedReasoningEfforts:[{reasoningEffort:"high"}]}],nextCursor:p.cursor?null:"two"});
 if(method==="account/rateLimits/read")return reply({rateLimits:{primary:{usedPercent:22}}});
 if(method==="thread/start"||method==="thread/resume")return reply({thread:{id:threadId},model:"beta"});
 if(method==="turn/start"){
   reply({turn:{id:"t"}});
   send({method:"item/agentMessage/delta",params:{threadId,delta:"hello"}});
   if(mode==="hang")return;
   if(mode==="exit")process.exit(4);
   send({method:"turn/completed",params:{threadId,turn:{id:"t",status:mode==="fail"?"failed":"completed"}}});
 }
 if(method==="turn/interrupt"){reply({});send({method:"turn/completed",params:{threadId,turn:{status:"interrupted"}}})}
 if(["session/new","session/load"].includes(method)){
   if(mode==="auth-error")return send({id,error:{code:-1,message:"auth_unavailable"}});
   const publish=()=>update({sessionUpdate:"config_option_update",configOptions});
   if(mode==="early" || mode==="late"){
     if(mode==="early")publish();
     reply({sessionId:threadId,configOptions:[{id:"speed"}]});
     if(mode==="late")setTimeout(publish,30);
     return;
   }
   return reply({sessionId:threadId,configOptions});
 }
 if(method==="session/set_config_option"){configOptions.find(c=>c.id===p.configId).currentValue=p.value;return reply({configOptions})}
 if(method==="session/prompt"){
  prompt=id;
  if(mode==="exit")process.exit(3);
  if(mode==="fail")return send({id,error:{code:-1,message:"failed"}});
  update({sessionUpdate:"agent_thought_chunk",content:{text:"summary"}});
  update({sessionUpdate:"tool_call",toolCallId:"call",title:"Read"});
  update({sessionUpdate:"tool_call_update",toolCallId:"call",status:"completed",rawOutput:"ok"});
  update({sessionUpdate:"agent_message_chunk",content:{text:"hello"}});
  if(mode==="hang")return;
  if(mode==="approval")return send({id:"approve",method:"session/request_permission",params:{sessionId:threadId,toolCall:{title:"read"},options:[{kind:"allow_once",optionId:"once"}]}});
  reply({stopReason:"end_turn"});
 }
 if(id==="approve")send({id:prompt,result:{stopReason:"end_turn"}});
 if(method==="session/cancel")send({id:prompt,result:{stopReason:"cancelled"}});
});
`,
    { mode: 0o755 },
  );
  return {
    binary,
    cwd,
    requests: async () =>
      (await readFile(log, 'utf8'))
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l)),
  };
}
export async function collect(run: AgentRun) {
  const result = [];
  for await (const e of run.events) result.push(e);
  return result;
}
