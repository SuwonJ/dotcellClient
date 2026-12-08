const $ = (id) => document.getElementById(id);
const MAX_DOCUMENT_CELLS = 512;
const CHUNK_CELLS = 16;

function dots(pattern){let n=0;for(const ch of pattern){const d=ch.charCodeAt(0)-48;if(d>=1&&d<=6)n|=1<<(d-1)}return n}
const latin=Object.fromEntries(Object.entries({
a:"1",b:"12",c:"14",d:"145",e:"15",f:"124",g:"1245",h:"125",i:"24",j:"245",
k:"13",l:"123",m:"134",n:"1345",o:"135",p:"1234",q:"12345",r:"1235",s:"234",t:"2345",
u:"136",v:"1236",w:"2456",x:"1346",y:"13456",z:"1356"}).map(([k,v])=>[k,dots(v)]));
const punctuation=Object.fromEntries(Object.entries({".":"256",",":"2","?":"236","!":"235",":":"25",";":"23","-":"36","/":"34","\n":"0"," ":"0"}).map(([k,v])=>[k,dots(v)]));
const initial=["4","6,4","14","24","6,24","5","15","45","6,45","6","6,6","","46","6,46","56","124","125","145","245"];
const medial=["126","1235","345","345,1235","234","1345","156","34","136","1236","1236,1235","13456","346","134","1234","1234,1235","134,1235","146","246","2456","135"];
const finalPat=["","1","1,1","1,3","25","25,13","25,356","35","2","2,1","2,26","2,12","2,3","2,236","2,256","2,356","26","12","12,3","3","34","2356","13","23","235","236","256","356"];
function addPatterns(out,s){if(s)for(const p of s.split(","))out.push(dots(p))}
function translate(input){
  const out=[];let korean=false,unsupported=0,digitRun=false;
  for(const ch of [...input.slice(0,1200)]){
    const cp=ch.codePointAt(0);
    if(cp>=0x2800&&cp<=0x283f){out.push(cp-0x2800);digitRun=false}
    else if(cp>=0xac00&&cp<=0xd7a3){korean=true;digitRun=false;const n=cp-0xac00;addPatterns(out,initial[Math.floor(n/(21*28))]);addPatterns(out,medial[Math.floor(n/28)%21]);addPatterns(out,finalPat[n%28])}
    else if(ch>="0"&&ch<="9"){if(!digitRun)out.push(dots("3456"));digitRun=true;out.push(latin["jabcdefghi"[Number(ch)]])}
    else if(/[A-Za-z]/.test(ch)){digitRun=false;if(/[A-Z]/.test(ch))out.push(dots("6"));out.push(latin[ch.toLowerCase()])}
    else if(Object.prototype.hasOwnProperty.call(punctuation,ch)){digitRun=false;out.push(punctuation[ch])}
    else if(ch==="\r"||ch==="\t"){digitRun=false;out.push(0)}
    else{digitRun=false;unsupported++;out.push(dots("123456"))}
  }
  const pages=[];for(let i=0;i<out.length;i+=4){const p=out.slice(i,i+4);while(p.length<4)p.push(0);pages.push(p)}
  if(!pages.length)pages.push([0,0,0,0]);
  return {cells:out,pages,korean,unsupported};
}
function asUnicode(cells){return cells.map(v=>String.fromCodePoint(0x2800+v)).join("")}

let translated=translate($("textInput").value), previewPage=0, hardwarePage=0, mode="offline", seq=0;
let transport=null;

function time(){return new Date().toLocaleTimeString("ko-KR",{hour12:false,hour:"2-digit",minute:"2-digit",second:"2-digit"})}
function log(kind,msg){
  const line=document.createElement("div");line.className="logline "+kind;line.textContent=`${time()}  ${kind.toUpperCase().padEnd(4)}  ${msg}`;
  $("log").append(line);$("log").scrollTop=$("log").scrollHeight;
}
function render(){
  const pages=translated.pages,total=pages.length,cells=pages[Math.min(previewPage,total-1)];
  $("brailleCells").innerHTML="";
  cells.forEach((cell,i)=>{
    const el=document.createElement("div");el.className="braille-cell";
    const label=document.createElement("span");label.className="cell-label";label.textContent=String(i+1).padStart(2,"0");el.append(label);
    for(let bit=0;bit<6;bit++){const dot=document.createElement("i");dot.className="dot"+((cell&(1<<bit))?" on":"");el.append(dot)}
    $("brailleCells").append(el);
  });
  $("unicodePreview").textContent=asUnicode(cells);
  $("pageCounter").textContent=`PAGE ${String(previewPage+1).padStart(2,"0")} / ${String(total).padStart(2,"0")}`;
  $("prevBtn").disabled=previewPage<=0;$("nextBtn").disabled=previewPage>=total-1;
  $("docStats").textContent=`${translated.cells.length} cells · ${total} page${total===1?"":"s"}`;
  $("hardwarePage").textContent=hardwarePage? `${hardwarePage} / ${total}`:"—";
  $("progressBar").style.width=hardwarePage? `${Math.min(100,hardwarePage/total*100)}%`:"0%";
  $("simulateIrBtn").disabled=mode!=="sim"||hardwarePage>=total;
}
function convert(){
  translated=translate($("textInput").value);previewPage=0;hardwarePage=0;
  const extra=[];if(translated.korean)extra.push(`한글 ${translated.cells.length}셀`);if(translated.unsupported)extra.push(`미지원 ${translated.unsupported}자 → ⠿`);
  if(translated.cells.length>MAX_DOCUMENT_CELLS)extra.push(`전송 한도 ${MAX_DOCUMENT_CELLS}셀 초과`);
  $("translationNotice").textContent="Android와 동일한 자모 분해 기반 시험용 점역입니다. "+extra.join(" · ");
  $("transportStatus").textContent="변환 완료 · 전체 전송 대기";$("transferFlow").textContent="대기";render();
}
function setMode(next,label){
  mode=next;const pill=$("connectionPill");pill.className="connection-pill "+(next==="offline"?"offline":next==="sim"?"sim":"");
  pill.querySelector("b").textContent=label;$("connectBtn").disabled=next==="serial";$("disconnectBtn").disabled=next!=="serial";
  $("simBtn").textContent=next==="sim"?"시뮬레이션 종료":"시뮬레이션 모드";render();
}
function onIncomingLine(line){
  log(line.startsWith("ERR")?"err":line.startsWith("ACK")||line.startsWith("PAGE")?"rx":"info",line);
  if(line.startsWith("PAGE,")){
    const p=line.split(",");const current=Number(p[1]),total=Number(p[2]);
    if(Number.isFinite(current)&&current>0){hardwarePage=current;previewPage=Math.min(current-1,translated.pages.length-1);$("transportStatus").textContent=`하드웨어 페이지 ${current} / ${total} · IR 다음 입력 대기`;render()}
  }
}
class SerialLink{
  constructor(){this.port=null;this.reader=null;this.writer=null;this.buffer="";this.waiters=[];this.closed=false}
  async connect(){
    if(!("serial" in navigator))throw new Error("이 브라우저는 Web Serial을 지원하지 않습니다.");
    this.port=await navigator.serial.requestPort();await this.port.open({baudRate:9600});
    this.writer=this.port.writable.getWriter();this.closed=false;this.readLoop();
  }
  async readLoop(){
    const decoder=new TextDecoder();this.reader=this.port.readable.getReader();
    try{while(!this.closed){const {value,done}=await this.reader.read();if(done)break;this.buffer+=decoder.decode(value,{stream:true});let idx;while((idx=this.buffer.indexOf("\n"))>=0){const line=this.buffer.slice(0,idx).replace(/\r/g,"").trim();this.buffer=this.buffer.slice(idx+1);if(line)this.dispatch(line)}}}
    catch(e){if(!this.closed)log("err","READ "+e.message)}
    finally{try{this.reader?.releaseLock()}catch{}}
  }
  dispatch(line){onIncomingLine(line);for(const w of [...this.waiters])if(w.predicate(line)){clearTimeout(w.timer);this.waiters.splice(this.waiters.indexOf(w),1);w.resolve(line);break}}
  waitFor(predicate,timeout=2300){return new Promise((resolve,reject)=>{const w={predicate,resolve,reject,timer:null};w.timer=setTimeout(()=>{const i=this.waiters.indexOf(w);if(i>=0)this.waiters.splice(i,1);reject(new Error("ACK 시간 초과"))},timeout);this.waiters.push(w)})}
  async write(line){log("tx",line);await this.writer.write(new TextEncoder().encode(line+"\n"))}
  async exchange(command,id,stage){
    let last=null;for(let attempt=0;attempt<2;attempt++){try{const wait=this.waitFor(line=>{const p=line.split(",");return (p[0]==="ACK"&&p[1]===String(id)&&(stage? p[2]===stage:true))||(p[0]==="ERR"&&(p[1]===String(id)||p[1]==="-"))});await this.write(command);const line=await wait;if(line.startsWith("ERR"))throw new Error(line);return line}catch(e){last=e;log("info",`retry ${attempt+1}/2 · ${e.message}`)}}throw last||new Error("전송 실패")
  }
  async sendDocument(cells){
    const id=seq=(seq+1)%10000;await this.exchange(`B,${id},${cells.length}`,id,"B");
    for(let off=0;off<cells.length;off+=CHUNK_CELLS){const chunk=cells.slice(off,off+CHUNK_CELLS);const hex=chunk.map(v=>v.toString(16).padStart(2,"0").toUpperCase()).join("");await this.exchange(`D,${id},${off},${hex}`,id,"D")}
    return await this.exchange(`E,${id}`,id,"E");
  }
  async close(){this.closed=true;try{await this.reader?.cancel()}catch{}try{this.reader?.releaseLock()}catch{}try{this.writer?.releaseLock()}catch{}try{await this.port?.close()}catch{}}
}
async function connect(){
  try{transport=new SerialLink();await transport.connect();setMode("serial","시리얼 연결됨");log("info","CONNECTED · 9600 baud");$("transportStatus").textContent="연결됨 · 점자 문서를 전송할 수 있습니다."}
  catch(e){transport=null;setMode("offline","연결되지 않음");log("err",e.message)}
}
async function disconnect(){if(transport)await transport.close();transport=null;setMode("offline","연결되지 않음");log("info","DISCONNECTED")}
async function sendDocument(){
  if(translated.cells.length>MAX_DOCUMENT_CELLS){$("transportStatus").textContent=`전송 실패 · ${translated.cells.length}셀 / 최대 ${MAX_DOCUMENT_CELLS}셀`;return}
  if(mode==="offline"){$("transportStatus").textContent="시리얼에 연결하거나 시뮬레이션 모드를 켜세요.";return}
  $("sendBtn").disabled=true;$("transferFlow").textContent="B → D… → E";hardwarePage=0;render();
  try{
    if(mode==="serial"){const ack=await transport.sendDocument(translated.cells);const parts=ack.split(",");hardwarePage=1;previewPage=0;log("info",`READY · ${parts[3]||translated.pages.length} pages`)}
    else{const id=seq=(seq+1)%10000;log("tx",`B,${id},${translated.cells.length}`);await delay(180);log("rx",`ACK,${id},B,${translated.cells.length}`);for(let off=0;off<translated.cells.length;off+=CHUNK_CELLS){const n=Math.min(CHUNK_CELLS,translated.cells.length-off);log("tx",`D,${id},${off},<${n} cells>`);await delay(120);log("rx",`ACK,${id},D,${off+n}`)}log("tx",`E,${id}`);await delay(250);log("rx",`ACK,${id},E,${translated.pages.length}`);hardwarePage=1;previewPage=0;log("rx",`PAGE,1,${translated.pages.length},12`)}
    $("transportStatus").textContent=`전송 완료 · ${translated.cells.length}셀 · IR 자동 넘김 대기`;render();
  }catch(e){$("transportStatus").textContent="전송 실패 · "+e.message;log("err",e.message)}
  finally{$("sendBtn").disabled=false}
}
function delay(ms){return new Promise(r=>setTimeout(r,ms))}
$("convertBtn").onclick=convert;$("sampleBtn").onclick=()=>{$("textInput").value="DotCell은 네 칸의 점자를 손끝으로 전달합니다.\nHello 2026!";convert()};
$("prevBtn").onclick=()=>{if(previewPage>0){previewPage--;render()}};$("nextBtn").onclick=()=>{if(previewPage<translated.pages.length-1){previewPage++;render()}};
$("connectBtn").onclick=connect;$("disconnectBtn").onclick=disconnect;$("sendBtn").onclick=sendDocument;
$("simBtn").onclick=()=>{if(mode==="sim"){setMode("offline","연결되지 않음");log("info","SIMULATION OFF")}else{if(mode==="serial")return;setMode("sim","시뮬레이션");log("info","SIMULATION ON")}};
$("simulateIrBtn").onclick=()=>{if(mode==="sim"&&hardwarePage&&hardwarePage<translated.pages.length){hardwarePage++;previewPage=hardwarePage-1;log("rx",`PAGE,${hardwarePage},${translated.pages.length},4`);$("transportStatus").textContent=`가상 IR · 페이지 ${hardwarePage} / ${translated.pages.length}`;render()}};
$("clearLogBtn").onclick=()=>{$("log").innerHTML=""};
$("browserHint").textContent=("serial" in navigator)?"Chrome/Edge 계열에서 시리얼 연결 가능":"Web Serial 미지원 브라우저 · 시뮬레이션만 사용 가능";
convert();log("info","DotCell web demonstrator ready");
