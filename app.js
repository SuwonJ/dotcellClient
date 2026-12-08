const $ = (id) => document.getElementById(id);

const MAX_DOCUMENT_CELLS = 512;
const CHUNK_CELLS = 16;
const isIPad =
  /iPad/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const hasSerial = "serial" in navigator;

function dots(pattern) {
  let n = 0;
  for (const ch of pattern) {
    const d = ch.charCodeAt(0) - 48;
    if (d >= 1 && d <= 6) n |= 1 << (d - 1);
  }
  return n;
}

const latin = Object.fromEntries(
  Object.entries({
    a:"1", b:"12", c:"14", d:"145", e:"15", f:"124", g:"1245", h:"125", i:"24", j:"245",
    k:"13", l:"123", m:"134", n:"1345", o:"135", p:"1234", q:"12345", r:"1235", s:"234", t:"2345",
    u:"136", v:"1236", w:"2456", x:"1346", y:"13456", z:"1356"
  }).map(([k,v]) => [k,dots(v)])
);

const punctuation = Object.fromEntries(
  Object.entries({
    ".":"256", ",":"2", "?":"236", "!":"235", ":":"25", ";":"23", "-":"36", "/":"34", "\n":"0", " ":"0"
  }).map(([k,v]) => [k,dots(v)])
);

const initial = ["4","6,4","14","24","6,24","5","15","45","6,45","6","6,6","","46","6,46","56","124","125","145","245"];
const medial = ["126","1235","345","345,1235","234","1345","156","34","136","1236","1236,1235","13456","346","134","1234","1234,1235","134,1235","146","246","2456","135"];
const finalPat = ["","1","1,1","1,3","25","25,13","25,356","35","2","2,1","2,26","2,12","2,3","2,236","2,256","2,356","26","12","12,3","3","34","2356","13","23","235","236","256","356"];

function addPatterns(out, source) {
  if (!source) return;
  for (const p of source.split(",")) out.push(dots(p));
}

function translate(input) {
  const out = [];
  let unsupported = 0;
  let digitRun = false;

  for (const ch of [...input.slice(0, 1200)]) {
    const cp = ch.codePointAt(0);

    if (cp >= 0x2800 && cp <= 0x283f) {
      out.push(cp - 0x2800);
      digitRun = false;
    } else if (cp >= 0xac00 && cp <= 0xd7a3) {
      digitRun = false;
      const n = cp - 0xac00;
      addPatterns(out, initial[Math.floor(n / (21 * 28))]);
      addPatterns(out, medial[Math.floor(n / 28) % 21]);
      addPatterns(out, finalPat[n % 28]);
    } else if (ch >= "0" && ch <= "9") {
      if (!digitRun) out.push(dots("3456"));
      digitRun = true;
      out.push(latin["jabcdefghi"[Number(ch)]]);
    } else if (/[A-Za-z]/.test(ch)) {
      digitRun = false;
      if (/[A-Z]/.test(ch)) out.push(dots("6"));
      out.push(latin[ch.toLowerCase()]);
    } else if (Object.prototype.hasOwnProperty.call(punctuation, ch)) {
      digitRun = false;
      out.push(punctuation[ch]);
    } else if (ch === "\r" || ch === "\t") {
      digitRun = false;
      out.push(0);
    } else {
      digitRun = false;
      unsupported++;
      out.push(dots("123456"));
    }
  }

  const pages = [];
  for (let i = 0; i < out.length; i += 4) {
    const page = out.slice(i, i + 4);
    while (page.length < 4) page.push(0);
    pages.push(page);
  }
  if (!pages.length) pages.push([0,0,0,0]);

  return { cells: out, pages, unsupported };
}

let translated = translate($("textInput").value);
let page = 0;
let seq = 0;
let serial = null;
let demoConnected = false;

function showDialog(title, text) {
  $("dialogTitle").textContent = title;
  $("dialogText").textContent = text;
  $("messageDialog").showModal();
}

function renderState() {
  const cells = translated.pages[page] || [0,0,0,0];

  $("brailleState").replaceChildren(
    ...cells.map((cell) => {
      const el = document.createElement("div");
      el.className = "braille-cell";

      // Standard 6-dot braille positions:
      // 1 4
      // 2 5
      // 3 6
      for (const bit of [0,3,1,4,2,5]) {
        const dot = document.createElement("i");
        dot.className = "braille-dot" + ((cell & (1 << bit)) ? " on" : "");
        el.append(dot);
      }
      return el;
    })
  );

  $("pageCount").textContent = `${page + 1} / ${translated.pages.length}`;
  $("prevBtn").disabled = page === 0;
  $("nextBtn").disabled = page >= translated.pages.length - 1;
}

function convert() {
  translated = translate($("textInput").value);
  page = 0;
  renderState();
}

function portLabel(port) {
  const info = port.getInfo?.() || {};
  if (info.usbVendorId || info.usbProductId) {
    return `USB ${info.usbVendorId?.toString(16).toUpperCase() || "----"}:${info.usbProductId?.toString(16).toUpperCase() || "----"}`;
  }
  return "Arduino / Bluetooth Serial";
}

function setDeviceUI() {
  if (serial) {
    $("deviceBadge").textContent = "LIVE";
    $("connectBtn").textContent = "연결 해제";
    return;
  }
  if (demoConnected) {
    $("deviceBadge").textContent = "READY";
    $("connectBtn").textContent = "종료";
    return;
  }
  $("deviceBadge").textContent = isIPad ? "iPAD" : (hasSerial ? "SERIAL" : "DEMO");
  $("connectBtn").textContent = hasSerial ? "연결" : "시작";
}

class SerialTransport {
  constructor() {
    this.port = null;
    this.reader = null;
    this.writer = null;
    this.buffer = "";
    this.waiters = [];
    this.closed = false;
  }

  async connect() {
    this.port = await navigator.serial.requestPort();
    await this.port.open({ baudRate: 9600 });
    this.writer = this.port.writable.getWriter();
    this.closed = false;
    this.readLoop();
    return portLabel(this.port);
  }

  async readLoop() {
    const decoder = new TextDecoder();
    this.reader = this.port.readable.getReader();

    try {
      while (!this.closed) {
        const { value, done } = await this.reader.read();
        if (done) break;

        this.buffer += decoder.decode(value, { stream:true });
        let newline;

        while ((newline = this.buffer.indexOf("\n")) >= 0) {
          const line = this.buffer.slice(0, newline).replace(/\r/g, "").trim();
          this.buffer = this.buffer.slice(newline + 1);
          if (line) this.dispatch(line);
        }
      }
    } catch (error) {
      if (!this.closed) showDialog("연결 오류", error.message);
    } finally {
      try { this.reader?.releaseLock(); } catch {}
    }
  }

  dispatch(line) {
    if (line.startsWith("PAGE,")) {
      const parts = line.split(",");
      const current = Number(parts[1]);
      if (Number.isFinite(current) && current > 0) {
        page = Math.min(current - 1, translated.pages.length - 1);
        renderState();
      }
    }

    for (const waiter of [...this.waiters]) {
      if (!waiter.test(line)) continue;
      clearTimeout(waiter.timer);
      this.waiters.splice(this.waiters.indexOf(waiter), 1);
      waiter.resolve(line);
      break;
    }
  }

  wait(test, timeout = 2400) {
    return new Promise((resolve, reject) => {
      const waiter = {
        test,
        resolve,
        reject,
        timer: setTimeout(() => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          reject(new Error("Arduino 응답 시간 초과"));
        }, timeout)
      };
      this.waiters.push(waiter);
    });
  }

  async exchange(command, id, stage) {
    let lastError = null;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const responsePromise = this.wait((line) => {
          const parts = line.split(",");
          return (
            (parts[0] === "ACK" && parts[1] === String(id) && parts[2] === stage) ||
            (parts[0] === "ERR" && (parts[1] === String(id) || parts[1] === "-"))
          );
        });

        await this.writer.write(new TextEncoder().encode(command + "\n"));
        const response = await responsePromise;
        if (response.startsWith("ERR")) throw new Error(response);
        return response;
      } catch (error) {
        lastError = error;
      }
    }

    throw lastError || new Error("전송 실패");
  }

  async sendFrame(cells) {
    const id = seq = (seq + 1) % 10000;
    const bits = cells
      .flatMap((cell) => Array.from({length:6}, (_,bit) => (cell & (1 << bit)) ? "1" : "0"))
      .join("");
    const responsePromise = this.wait((line) => {
      const parts = line.split(",");
      return (parts[0] === "ACK" && parts[1] === String(id)) ||
             (parts[0] === "ERR" && (parts[1] === String(id) || parts[1] === "-"));
    });
    await this.writer.write(new TextEncoder().encode(`F,${id},${bits}\n`));
    const line = await responsePromise;
    if (line.startsWith("ERR")) throw new Error(line);
    return line;
  }

  async send(cells) {
    const id = seq = (seq + 1) % 10000;

    await this.exchange(`B,${id},${cells.length}`, id, "B");

    for (let offset = 0; offset < cells.length; offset += CHUNK_CELLS) {
      const chunk = cells.slice(offset, offset + CHUNK_CELLS);
      const hex = chunk
        .map((value) => value.toString(16).padStart(2, "0").toUpperCase())
        .join("");
      await this.exchange(`D,${id},${offset},${hex}`, id, "D");
    }

    return this.exchange(`E,${id}`, id, "E");
  }

  async close() {
    this.closed = true;
    try { await this.reader?.cancel(); } catch {}
    try { this.reader?.releaseLock(); } catch {}
    try { this.writer?.releaseLock(); } catch {}
    try { await this.port?.close(); } catch {}
  }
}

async function refreshPorts() {
  if (!hasSerial) {
    $("portName").textContent = "DotCell";
    return;
  }

  const ports = await navigator.serial.getPorts();
  $("portName").textContent = ports.length ? portLabel(ports[0]) : "Arduino / Bluetooth Serial";
}

async function connect() {
  if (!hasSerial) {
    demoConnected = !demoConnected;
    setDeviceUI();
    return;
  }

  if (serial) {
    await serial.close();
    serial = null;
    setDeviceUI();
    return;
  }

  try {
    serial = new SerialTransport();
    $("portName").textContent = await serial.connect();
  } catch (error) {
    serial = null;
    showDialog("연결 실패", error.message);
  }

  setDeviceUI();
}

async function resetNow() {
  const reset = [0,0,0,0];
  const button = $("resetBtn");
  const originalLabel = button.textContent;
  button.disabled = true;
  button.textContent = "초기화 중";

  try {
    if (serial) {
      await serial.sendFrame(reset);
    } else if (!demoConnected) {
      showDialog("연결 필요", "먼저 디바이스를 연결하세요.");
      return;
    } else {
      await new Promise((resolve) => setTimeout(resolve, 180));
    }

    translated = { cells: [], pages: [[0,0,0,0]], unsupported: 0 };
    page = 0;
    $("textInput").value = "";
    renderState();

    button.textContent = "완료";
    setTimeout(() => { button.textContent = originalLabel; }, 700);
  } catch (error) {
    button.textContent = originalLabel;
    showDialog("초기화 실패", error.message);
  } finally {
    button.disabled = false;
  }
}

async function send() {
  if (translated.cells.length > MAX_DOCUMENT_CELLS) {
    showDialog("전송 불가", `최대 ${MAX_DOCUMENT_CELLS}셀까지 전송할 수 있습니다.`);
    return;
  }

  if (!serial && !demoConnected) {
    showDialog("연결 필요", "먼저 디바이스를 연결하세요.");
    return;
  }

  const button = $("sendBtn");
  const originalLabel = button.textContent;
  button.disabled = true;
  button.textContent = "전송 중";

  try {
    if (serial) {
      await serial.send(translated.cells);
    } else {
      await new Promise((resolve) => setTimeout(resolve, 420));
    }
    button.textContent = "완료";
    setTimeout(() => {
      button.textContent = originalLabel;
    }, 900);
  } catch (error) {
    button.textContent = originalLabel;
    showDialog("전송 실패", error.message);
  } finally {
    button.disabled = false;
  }
}

$("refreshBtn").onclick = refreshPorts;
$("portField").onclick = refreshPorts;
$("connectBtn").onclick = connect;
$("convertBtn").onclick = convert;
$("sampleBtn").onclick = () => {
  $("textInput").value = "DotCell은 네 칸의 점자를 손끝으로 전달합니다.\nHello 2026!";
  convert();
};
$("prevBtn").onclick = () => {
  if (page > 0) {
    page--;
    renderState();
  }
};
$("nextBtn").onclick = () => {
  if (page < translated.pages.length - 1) {
    page++;
    renderState();
  }
};
$("sendBtn").onclick = send;
$("resetBtn").onclick = resetNow;

convert();
refreshPorts();
setDeviceUI();
