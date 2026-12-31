// Real built main/preload/renderer, isolated data, local provider fixture and synthetic microphones.
const electron=require('electron'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const root=path.resolve(__dirname,'..','..'),profile=process.env.QA_COMPANION_PROFILE||fs.mkdtempSync(path.join(require('node:os').tmpdir(),'inspace-qa-profile-'));
electron.app.setPath('userData',profile);electron.app.getAppPath=()=>root;
electron.app.commandLine.appendSwitch('use-fake-device-for-media-stream');electron.app.commandLine.appendSwitch('use-fake-ui-for-media-stream');electron.app.commandLine.appendSwitch('disable-features','CalculateNativeWinOcclusion');
let chatLoads=0;
electron.app.on('web-contents-created',(_e,contents)=>{
 const load=contents.loadURL.bind(contents),get=contents.getURL.bind(contents);let chat=false;
 contents.loadURL=(url,...args)=>{if(String(url).startsWith('https://chatgpt.com')){chat=true;chatLoads++;return load(require('node:url').pathToFileURL(path.join(__dirname,'qa-daily-voice.html')).toString()+'?layout='+encodeURIComponent(process.env.QA_COMPANION_CHAT_LAYOUT||'classic'),...args)}return load(url,...args)};
 const insert=contents.insertText.bind(contents);contents.insertText=text=>{if(chat){if(!global.qa.state.connection.pageVisible)throw Error('Input page was hidden');global.qaInputVisible=true;}return insert(text)};contents.getURL=()=>chat?'https://chatgpt.com/c/11111111-1111-4111-8111-111111111111':get();
});
const file=path.join(root,'out/main/index.js');
const footer=`
global.qa={
 get windows(){return {main:mainWindow,overlay:subtitleOverlay?.rootWindow,chat:chatHostView}},get state(){return state()},get companion(){return companion},get store(){return store},get trainer(){return trainerStore},get settings(){return appSettings},get profile(){return electron.app.getPath('userData')},
 seed(){
   appSettings.setProviderReady('chatgpt-web',true);setConnection(appSettings.connection('chatgpt-web',false));
   trainerService.runtime.request=async (route,input)=>route==='/api/capabilities'?{ok:true,azure:false,ffmpeg:true,demucs:false,whisper:true}:route==='/api/voices'?{}:route==='/api/transcribe'?{text:input.reference}:Promise.reject(new Error('QA backend route '+route));
   trainerService.runtime.upload=async(_route,_field,bytes,_name,_mime,fields)=>{if(bytes.byteLength===0)throw new Error('empty recording');return {text:fields.reference_text}};
   learning=new LearningService(node_path.join(electron.app.getAppPath(),'resources','dictionaries','ecdict-en-zh'),async(prompt)=>{global.qaReviewPrompts??=[];global.qaReviewPrompts.push(prompt);const data=prompt.match(/卡片资料：(.*)/)?.[1];const cardUpdates=data?JSON.parse(data).map(card=>({cardId:card.id,explanation:'抽出时间',example:'I make time for reading.',question:'What do you enjoy?',reason:'示例复盘',observation:'not-observed',evidence:{turnIndex:0,quote:JSON.parse(prompt.match(/编号对话：(.*)/)[1])[0].text.slice(0,100)}})):undefined;return {topic:'视频陪练',summary:'已围绕材料表达自己的想法。',issues:[],vocabulary:[],nextPractice:'继续用自己的经历练习。',sentenceAnalyses:[],...(cardUpdates?{cardUpdates}:{})}},()=>appSettings.practicePreferences().promptOverrides);
   const fs=require('node:fs');fs.mkdirSync(node_path.join(electron.app.getPath('userData'),'trainer','media'),{recursive:true});fs.copyFileSync(node_path.join(electron.app.getAppPath(),'tests','electron','segmentation-import-fixture.mp3'),node_path.join(electron.app.getPath('userData'),'trainer','media','qa.mp3'));
   const materials=trainerStore.list().materials;
   return materials[0]||trainerStore.add({title:'QA 视频陪练 · Make time',kind:'video',audio:'qa.mp3',offset:20,url:'https://example.com/video',sentences:[{id:require('node:crypto').randomUUID(),text:'You make time for the things that matter.',start:0,end:1.5},{id:require('node:crypto').randomUUID(),text:'Start with one small change today.',start:1.5,end:3}]});
 },
 async say(text,speaker='user'){await chatHostView.webContents.executeJavaScript('window.say('+JSON.stringify(text)+','+JSON.stringify(speaker)+')')},
 async wall(){const fs=require('node:fs'),width=900,height=400,pixels=Buffer.alloc(width*height*4);for(let y=0;y<height;y++)for(let x=0;x<width;x++){const i=(y*width+x)*4;pixels[i]=90+Math.round(x/width*100);pixels[i+1]=80+Math.round(y/height*100);pixels[i+2]=55;pixels[i+3]=255;}const file=node_path.join(electron.app.getPath('userData'),'wallpaper-source.png');fs.writeFileSync(file,require('electron').nativeImage.createFromBitmap(pixels,{width,height}).toPNG());require('electron').dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});return file;}
};
`;
const testModule=new Module(file,module);testModule.filename=file;testModule.paths=Module._nodeModulePaths(path.dirname(file));testModule._compile(fs.readFileSync(file,'utf8')+footer,file);
global.qaChatLoads=()=>chatLoads;
