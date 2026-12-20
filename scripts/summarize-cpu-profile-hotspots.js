import fs from 'node:fs';
import path from 'node:path';
const root=process.argv[2]||'.artifacts/unit-test-profile',cpuDir=path.join(root,'cpu');
const mapPath=path.join(root,'process-map.jsonl');
const records=fs.existsSync(mapPath)?fs.readFileSync(mapPath,'utf8').split('\n').filter(Boolean).map(JSON.parse):[];
const starts=new Map(records.filter(x=>x.event==='start').map(x=>[x.pid+':'+(x.threadId??0),x]));
const testArg=argv=>argv.find(x=>typeof x==='string'&&/\.test\.js$/.test(x));
const resolveTest=(pid,tid)=>{const own=starts.get(pid+':0'),ownArg=testArg(own?.argv||[]);if(ownArg)return path.relative(process.cwd(),path.resolve(ownArg)).split(path.sep).join('/');let cur=starts.get(pid+':'+tid)||own,guard=0;while(cur&&guard++<20){const arg=testArg(cur.argv||[]);if(arg)return path.relative(process.cwd(),path.resolve(arg)).split(path.sep).join('/');cur=starts.get(cur.ppid+':0');}return '<unattributed>';};
const files=[],walk=d=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);if(e.isDirectory())walk(p);else if(e.name.endsWith('.cpuprofile'))files.push(p);}};walk(cpuDir);
const byFile=new Map();let totalActiveUs=0,totalIdleUs=0;
for(const file of files){
 let p;try{p=JSON.parse(fs.readFileSync(file,'utf8'));}catch{continue;}
 const m=path.basename(file).match(/^CPU\.\d{8}\.\d{6}\.(\d+)\.(\d+)\./),pid=m?Number(m[1]):null,tid=m?Number(m[2]):null,testFile=pid?resolveTest(pid,tid):'<unattributed>';
 const nodes=new Map((p.nodes||[]).map(n=>[n.id,n])),parents=new Map();for(const n of p.nodes||[])for(const child of n.children||[])parents.set(child,n.id);
 const group=byFile.get(testFile)||{file:testFile,cpuUs:0,profiles:0,samples:0,functions:new Map()};group.profiles++;byFile.set(testFile,group);
 for(let i=0;i<(p.samples||[]).length;i++){
  const dt=(p.timeDeltas||[])[i]||0;let n=nodes.get(p.samples[i]),stack=[],guard=0;
  while(n&&guard++<100){const f=n.callFrame||{};stack.push({name:f.functionName||'(anonymous)',url:f.url||''});n=nodes.get(parents.get(n.id));}
  stack.reverse();const idle=stack.some(x=>/idle|epoll|uv_run|poll/i.test(x.name));
  if(idle){totalIdleUs+=dt;continue;}
  totalActiveUs+=dt;group.cpuUs+=dt;group.samples++;
  const leaf=stack.at(-1)||{name:'(unknown)',url:''},key=leaf.name+' | '+(leaf.url?path.basename(leaf.url):'<native>');
  group.functions.set(key,(group.functions.get(key)||0)+dt);
 }
}
const ranked=[...byFile.values()].sort((a,b)=>b.cpuUs-a.cpuUs),fmt=n=>(n/1000).toFixed(1);
const lines=['# CPU effort by test file','','Profiles are attributed to the test-file process using PID and parent-PID metadata. Child processes spawned by a test (including Node syntax-check subprocesses) are attributed to the nearest parent test process. Unattributed runner profiles are shown separately.','',
'- Captured profiles: '+files.length,'- Active sampled CPU: '+fmt(totalActiveUs)+' ms','- Idle/event-loop sampled time: '+fmt(totalIdleUs)+' ms','','## Test files ranked by sampled CPU work','','| Rank | Test file | Active CPU (ms) | Profiles | Active samples |','|---:|---|---:|---:|---:|',
...ranked.slice(0,40).map((x,i)=>'| '+(i+1)+' | '+x.file+' | '+fmt(x.cpuUs)+' | '+x.profiles+' | '+x.samples+' |'),'','## Top self-sampled functions by test file','',
...ranked.slice(0,20).map(x=>'### '+x.file+'\n\n| Function | Self CPU (ms) |\n|---|---:|\n'+[...x.functions.entries()].sort((a,b)=>b[1]-a[1]).slice(0,10).map(([n,v])=>'| '+n.replaceAll('|','\\\\|')+' | '+fmt(v)+' |').join('\n')),''];
fs.writeFileSync(path.join(root,'cpu-hotspots-by-test.md'),lines.join('\n'));
const data=ranked.filter(x=>x.file!=='<unattributed>').slice(0,30),w=1400,left=510,top=55,row=24,bw=820,h=top+data.length*row+35,max=Math.max(1,...data.map(x=>x.cpuUs));
let body='<text x="20" y="28" font-size="20" font-weight="bold">Test files ranked by sampled CPU work</text>';
data.forEach((x,i)=>{const y=top+i*row,z=Math.max(1,x.cpuUs/max*bw);body+='<text x="12" y="'+(y+15)+'" font-size="11">'+x.file.replaceAll('&','&amp;').replaceAll('<','&lt;')+'</text><rect x="'+left+'" y="'+y+'" width="'+z+'" height="15" fill="#3977b8"><title>'+x.file+': '+fmt(x.cpuUs)+' ms</title></rect><text x="'+(left+z+6)+'" y="'+(y+12)+'" font-size="10">'+fmt(x.cpuUs)+'</text>';});
fs.writeFileSync(path.join(root,'graphs','file-cpu-effort-chart.svg'),'<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+'" viewBox="0 0 '+w+' '+h+'"><style>text{font-family:Arial,sans-serif;fill:#202124}</style>'+body+'</svg>');
fs.writeFileSync(path.join(root,'cpu-hotspots-index.json'),JSON.stringify({activeSampledCpuMs:totalActiveUs/1000,idleSampledMs:totalIdleUs/1000,files:ranked.map(x=>({file:x.file,activeCpuMs:x.cpuUs/1000,profiles:x.profiles,samples:x.samples,topFunctions:[...x.functions.entries()].sort((a,b)=>b[1]-a[1]).slice(0,20).map(([functionName,us])=>({functionName,selfCpuMs:us/1000}))}))},null,2)+'\n');
console.log(JSON.stringify({files:ranked.length,top:ranked.slice(0,8).map(x=>({file:x.file,cpuMs:x.cpuUs/1000,profiles:x.profiles})),activeCpuMs:totalActiveUs/1000,idleMs:totalIdleUs/1000}));
