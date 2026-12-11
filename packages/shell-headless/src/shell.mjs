// 無視窗外殼：沒有任何視窗。它的存在本身證明「外殼可替換」——引擎若偷偷依賴 Electron，這裡會跑不起來（docs/02）。
// 提供：引擎的 ports（檔案、時鐘、識別字、AI 接法）、DeckSurface（以無視窗的 DOM 算定位點）、UiDriver（語意目標的畫面模型）。
import path from 'node:path';
import {
  Engine, createNodeFs, createClock, createIds, createAdapterFactory, createExtensionHost, loadSchemas, DEFAULT_SPECS_DIR,
} from '../../engine/src/index.mjs';
import { applyOps, parseHtml } from '../../core/src/index.mjs';
import { createUiModel } from './ui-model.mjs';

export class Killed extends Error {
  constructor() { super('killed'); this.code = 'killed'; }
}

// 在真實的 FsPort 外面包一層故障注入：模擬「下一次寫記錄檔時，在隨機的位元組位置強制終止」。
// faults.truncateIsNoop：刻意做壞的替身，截斷不生效（用來證明 S12 會擋住壞掉的當機復原）。
function withFaults(fs, faults = {}) {
  let armed = null;
  return {
    ...fs,
    addWriteRoot: fs.addWriteRoot,
    armKill(random) { armed = random; },
    get killArmed() { return armed !== null; },
    append(p, text) {
      if (armed && p.endsWith('events.ndjson')) {
        const bytes = Buffer.from(text);
        const cut = Math.floor(armed() * (bytes.length + 1)); // 0 到全部，含兩端
        armed = null;
        if (cut > 0) fs.append(p, bytes.subarray(0, cut));
        throw new Killed();
      }
      return fs.append(p, text);
    },
    truncate(p, size) {
      if (faults.truncateIsNoop) return;
      return fs.truncate(p, size);
    },
  };
}

// NetFetchPort 的假實作：只有 responses 列出的網址有回應，其餘一律失敗；每次呼叫都記進 requests。
export function createFakeNet({ responses = [], readFixture } = {}) {
  const requests = [];
  return {
    requests,
    fetch(url) {
      requests.push({ url });
      const r = responses.find((x) => x.url === url);
      if (!r) return { ok: false, error: 'offline' };
      return { ok: r.status >= 200 && r.status < 300, status: r.status, body: readFixture(r.body) };
    },
  };
}

export function createHeadlessShell({
  configDir, homeDir, clock, seed, cassettePath, specsDir = DEFAULT_SPECS_DIR, fsFaults, platform = process.platform, net, adapterOptions = {},
}) {
  const fs = withFaults(createNodeFs({ writeRoots: [configDir, homeDir] }), fsFaults);
  const ports = {
    fs,
    clock: createClock(clock),
    ids: createIds(seed),
    // adapterOptions：測試注入假的 Claude Agent SDK（loadSdk）；劇情一律用卡帶，不連網
    adapters: createAdapterFactory({ specsDir, cassettePath, ...adapterOptions }),
    net: createFakeNet(net),
    extensions: createExtensionHost(),
  };
  const schemas = loadSchemas(path.join(specsDir, 'schemas'));
  const listeners = new Set();
  const shell = {
    fs,
    ports,
    schemas,
    engine: null,
    // 啟動引擎；有 meetingDir 時開啟那場會議（當機或搬移後重開）
    startEngine({ meetingDir } = {}) {
      const engine = new Engine({ ports, paths: { specsDir, configDir, homeDir }, shell: 'headless', platform: normPlatform(platform), schemas });
      engine.on((f) => { for (const fn of listeners) fn(f); });
      shell.engine = engine;
      if (meetingDir) engine.openMeeting(meetingDir);
      return engine;
    },
    onFact(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    // DeckSurfacePort（無視窗版）：在工作副本裡以頁碼與文字找元素，算出定位點
    deck: {
      anchorFor: (q) => shell.engine.anchorFor(q),
    },
    // 兩棵樹（docs/06）：main 是「頁面上的 DOM」的無視窗替身＝工作副本加上還沒落地的預覽操作；
    // preview 是時間軸拖到某個時間點時的唯讀檢視。兩者都只在記憶體裡，不寫任何檔案。
    surface: { previewOps: [], previewSeq: null },
    setPreviewOps(ops) { shell.surface.previewOps = ops; },
    // 回傳 { doc, baseHtml }：baseHtml 是定位點所依據的來源快照
    surfaceDoc(name = 'main') {
      const e = shell.engine;
      if (name === 'preview') {
        if (shell.surface.previewSeq === null) return null;
        const w = e.workAt(shell.surface.previewSeq);
        return w && { doc: parseHtml(w.html), baseHtml: w.snapshotHtml };
      }
      const baseHtml = e.snapshotText();
      let html = e.fs.readText(path.join(e.meetingDir, 'work', 'deck.html'));
      if (shell.surface.previewOps.length) {
        const anchors = Object.fromEntries(Object.values(e.state.marks).map((m) => [m.id, m.anchor]));
        html = applyOps(html, shell.surface.previewOps, { anchors, profile: e.profileFor(e.state.deck.profile), baseHtml });
      }
      return { doc: parseHtml(html), baseHtml };
    },
  };
  shell.ui = createUiModel(shell);
  return shell;
}

const normPlatform = (p) => (['darwin', 'win32', 'linux'].includes(p) ? p : 'linux');
