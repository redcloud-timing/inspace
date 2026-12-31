// Actual built main/preload/renderer. All provider requests are local fixtures; profile is isolated.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),electron=require('electron');
const originalFetch=electron.net.fetch.bind(electron.net);global.qaSelectionRequests=[];global.qaSelectionMode='valid';
electron.net.fetch=async(input,init)=>{
 if(String(input)!=='https://api.deepseek.com/chat/completions')return originalFetch(input,init);
 const body=JSON.parse(init.body),prompt=body.messages[1].content,payload=JSON.parse(prompt.split('以下 JSON 仅为候选资料：\n\n')[1]);global.qaSelectionRequests.push(body);
 const candidate=payload.candidates.at(-1);const selection={cardId:global.qaSelectionMode==='invalid'?'99999999-9999-4999-8999-999999999999':candidate.cardId,activity:candidate.allowedActivities[0],reason:'这是本地夹具提供的后续选择。',evidenceIds:candidate.evidenceIds.slice(0,1)};
 if(global.qaSelectionMode==='delayed')await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,1500);init.signal.addEventListener('abort',()=>{clearTimeout(timer);reject(new Error('aborted'))},{once:true})});
 return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(selection)}}]}));
};
electron.app.on('web-contents-created',(_event,contents)=>{
 const load=contents.loadURL.bind(contents);
 contents.loadURL=(url,...args)=>String(url).startsWith('https://chatgpt.com')?load(require('node:url').pathToFileURL(path.join(__dirname,'qa-study-chat.html')).toString(),...args):load(url,...args);
});
const file=path.resolve(__dirname,'qa-companion-main.cjs');
const code=fs.readFileSync(file,'utf8').replace("'qa-companion-chat.html'","'qa-study-chat.html'").replace('get profile(){','get selector(){return studySelector},get selectorSettings(){return selectorSettings},get profile(){');
const moduleInstance=new Module(file,module);moduleInstance.filename=file;moduleInstance.paths=Module._nodeModulePaths(path.dirname(file));moduleInstance._compile(code,file);
