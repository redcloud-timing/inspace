const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const file=path.resolve(__dirname,'qa-study-main.cjs');
const source=fs.readFileSync(file,'utf8').replace('get selector(){return studySelector}','get runtime(){return trainerService.runtime},get selector(){return studySelector}');
const instance=new Module(file,module);instance.filename=file;instance.paths=Module._nodeModulePaths(path.dirname(file));instance._compile(source,file);
const original=global.qa.seed;global.qaTtsRequests=[];
global.qa.seed=()=>{const material=original();const request=global.qa.runtime.request.bind(global.qa.runtime);global.qa.runtime.request=async(route,input)=>{if(route!=='/api/tts')return request(route,input);global.qaTtsRequests.push(input);if(global.qaTtsDelay)await new Promise(r=>setTimeout(r,global.qaTtsDelay));return {audio_b64:fs.readFileSync(path.join(__dirname,'segmentation-import-fixture.mp3')).toString('base64'),mime:'audio/mpeg',marks:[]}};return material};
