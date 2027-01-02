import {createWorker,OEM,PSM} from "tesseract.js";
import {classifyFrame} from "./training-extract";

// The UI receives an allowlist of field ids only. Terminating this worker also
// disposes of its OCR child during initialization, recognition or cancellation.
const base=self.location.origin+"/training-ocr";
const failed=()=>self.postMessage({error:true});
async function start(){
  const reader=await createWorker(["ara","eng"],OEM.LSTM_ONLY,{
    workerPath:base+"/worker.min.js",corePath:base+"/tesseract-core-lstm.wasm.js",
    langPath:base,workerBlobURL:false,cacheMethod:"none",gzip:true,errorHandler:failed
  });
  await reader.setParameters({tessedit_pageseg_mode:PSM.SPARSE_TEXT});
  self.onmessage=async(e:MessageEvent<Blob>)=>{
    try{
      const {data}=await reader.recognize(e.data);
      let result=classifyFrame(data.text);
      if(!result.blocked&&!result.fields.length){
        await reader.setParameters({tessedit_pageseg_mode:PSM.SINGLE_LINE});
        const retry=await reader.recognize(e.data);
        result=classifyFrame(retry.data.text);
        await reader.setParameters({tessedit_pageseg_mode:PSM.SPARSE_TEXT});
      }
      self.postMessage(result);
    }catch{failed()}
  };
  self.postMessage({ready:true});
}
void start().catch(failed);
