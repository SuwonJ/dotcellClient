const $=id=>document.getElementById(id);
const MAX_DOCUMENT_CELLS=512,CHUNK_CELLS=16;
const isIPad=/iPad/.test(navigator.userAgent)||(navigator.platform==="MacIntel"&&navigator.maxTouchPoints>1);
const hasSerial="serial" in navigator;

function dots(pattern){let n=0;for(const ch of pattern){const d=ch.charCodeAt(0)-48;if(d>=1&&d<=6)n|=1<<(d-1)}return n}
const latin=Object.fromEntries(Object.entries({a:"1",b:"12",c:"14",d:"145",e:"15",f:"124",g:"1245",h:"125",i:"24",j:"245",k:"13",l:"123",m:"134",n:"1345",o:"135",p:"1234",q:"12345",r:"1235",s:"234",t:"2345",u:"136",v:"1236",w:"2456",x:"1346",y:"13456",z:"1356"}).map(([k,v])=>[k,dots(v)]));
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
  if(!pages.length)pages.push([0,0,0,0]);return{cells:out,pages,korean,unsupported}
}
function unicode(cells){return cells.map(v=>String.fromCodePoint(0x2800+v)).join("")}
let translated,page=0,seq=0,serial=null,demoConnected=false;

function dialog(title,text){$("dialogTitle").textContent=title;$("dialogText").textContent=text;$("messageDialog").showModal()}
function setDeviceUI(){
  const demo=!hasSerial;
  $("deviceBadge").textContent=serial?"LIVE":demoConnected?"READY":isIPad?"iPAD":"SERIAL";
  if(serial){$("connectBtn").textContent="연결 해제"}
  else if(demoConnected){$("connectBtn").textContent="시연 종료"}
  else{$("connectBtn").textContent=demo?"시연 시작":"연결"}
}
function render(){
  const cells=translated.pages[page]||[0,0,0,0];
  $("brailleState").replaceChildren(...cells.map(cell=>{
    const e=document.createElement("div");e.className="braille-cell";
    for(const bit of [0,3,1,4,2,5]){
      const d=document.createElement("i");
      d.className="braille-dot"+((cell&(1<<bit))?" on":"");
      e.append(d);
    }
    return e;
  }));
  $("pageCount").textContent=`${page+1} / ${translated.pages.length}`;
  $("prevBtn").disabled=page===0;
  $("nextBtn").disabled=page>=translated.pages.length-1;
}
function convert(){
  translated=translate($("textInput").value);page=0;render();
  let note="한글은 자모 분해 기반 시험용 점역입니다. 약자·문맥 규칙은 미적용입니다.";
  if(translated.unsupported)note+=` 미지원 문자 ${translated.unsupported}개는 ⠿로 표시됩니다.`;
  if(translated.cells.length>MAX_DOCUMENT_CELLS)note+=` 전송 한도 ${MAX_DOCUMENT_CELLS}셀을 초과했습니다.`;
  
}
function portLabel(port){const i=port.getInfo?.()||{};return(i.usbVendorId||i.usbProductId)?`USB ${i.usbVendorId?.toString(16).toUpperCase()||"----"}:${i.usbProductId?.toString(16).toUpperCase()||"----"}`:"Arduino / Bluetooth Serial"}
class SerialTransport{
  constructor(){this.port=null;this.reader=null;this.writer=null;this.buffer="";this.waiters=[];this.closed=false}
  async connect(){this.port=await navigator.serial.requestPort();await this.port.open({baudRate:9600});this.writer=this.port.writable.getWriter();this.readLoop();return portLabel(this.port)}
  async readLoop(){const dec=new TextDecoder();this.reader=this.port.readable.getReader();try{while(!this.closed){const {value,done}=await this.reader.read();if(done)break;this.buffer+=dec.decode(value,{stream:true});let i;while((i=this.buffer.indexOf("\n"))>=0){const line=this.buffer.slice(0,i).replace(/\r/g,"").trim();this.buffer=this.buffer.slice(i+1);if(line)this.dispatch(line)}}}catch(e){if(!this.closed)this.waiters.splice(this.waiters.indexOf(w),1);w.resolve(line);break}}
  wait(test,ms=2400){return new Promise((resolve,reject)=>{const w={test,resolve,reject,timer:setTimeout(()=>{const i=this.waiters.indexOf(w);if(i>=0)this.waiters.splice(i,1);reject(new Error("Arduino 응답 시간 초과"))},ms)};this.waiters.push(w)})}
  async exchange(cmd,id,stage){let last;for(let n=0;n<2;n++){try{const wait=this.wait(line=>{const p=line.split(",");return(p[0]==="ACK"&&p[1]===String(id)&&p[2]===stage)||(p[0]==="ERR"&&(p[1]===String(id)||p[1]==="-"))});await this.writer.write(new TextEncoder().encode(cmd+"\n"));const line=await wait;if(line.startsWith("ERR"))throw new Error(line);return line}catch(e){last=e}}throw last}
  async send(cells){const id=seq=(seq+1)%10000;await this.exchange(`B,${id},${cells.length}`,id,"B");for(let off=0;off<cells.length;off+=CHUNK_CELLS){const chunk=cells.slice(off,off+CHUNK_CELLS);const hex=chunk.map(v=>v.toString(16).padStart(2,"0").toUpperCase()).join("");await this.exchange(`D,${id},${off},${hex}`,id,"D")}return this.exchange(`E,${id}`,id,"E")}
  async close(){this.closed=true;try{await this.reader?.cancel()}catch{}try{this.reader?.releaseLock()}catch{}try{this.writer?.releaseLock()}catch{}try{await this.port?.close()}catch{}}
}
async function refreshPorts(){
  if(!hasSerial){$("portName").textContent="DotCell";return}
  const ports=await navigator.serial.getPorts();$("portName").textContent=ports.length?portLabel(ports[0]):"Arduino / Bluetooth Serial";
}
async function connect(){
  if(!hasSerial){demoConnected=!demoConnected;setDeviceUI();return}
  if(serial){await serial.close();serial=null;setDeviceUI();return}
  try{serial=new SerialTransport();$("portName").textContent=await serial.connect();setDeviceUI()}catch(e){serial=null;
  try{
    if(serial){const ack=await serial.send(translated.cells);$("portField").onclick=refreshPorts;$("connectBtn").onclick=connect;
$("convertBtn").onclick=convert;$("sampleBtn").onclick=()=>{$("textInput").value="DotCell은 네 칸의 점자를 손끝으로 전달합니다.\nHello 2026!";convert()};
$("prevBtn").onclick=()=>{if(page>0){page--;render()}};
$("nextBtn").onclick=()=>{if(page<translated.pages.length-1){page++;render()}};
$("sendBtn").onclick=send;
translated=translate($("textInput").value);convert();refreshPorts();setDeviceUI();
if(isIPad){$("deviceBadge").textContent="iPAD"}
