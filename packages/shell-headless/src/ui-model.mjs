// UiDriverPort 的無視窗版：畫面元件以「語意模型」存在（開著沒有、列了哪些項目、標籤是什麼），不畫像素。
//
// 能驗：visible、collapsed、fullscreen、text、labels、count、lanes、not_intersecting。
// not_intersecting 在這裡是「版面模型」的判斷：面板矩形由 core/layout.mjs 算出（與 Electron 外殼擺放視窗用的是同一份算法），
// 判斷「面板與投影片區域不相交，而且定位點在工作副本裡解析得到元素（元素在投影片區域內）」。
// 實際像素（元素的 getBoundingClientRect）只有視窗外殼量得到，由 Electron 冒煙測試驗證。
// 其餘不能驗的（在螢幕內、寬度、長寬比…）明確回報不支援，不假裝通過。
import YAML from 'yaml';
import { checkMatcher, intersects, isUserNote, layoutPanels, readOpValue, timelineModel } from '../../core/src/index.mjs';

const LAYER_LABEL = { builtin: '內建預設', global: '全域', meeting: '會議', none: '沒有載入', unloaded: '沒有載入' };
const SUPPORTED = new Set(['widget', 'part', 'item', 'visible', 'collapsed', 'fullscreen', 'text', 'labels', 'count', 'lanes', 'not_intersecting', 'badge']);
// 預演報告的各區塊（docs/06：重新綁定、待安置、重新套用、已被吸收、衝突）與它們在計畫裡的計數
const REPORT_PARTS = {
  marks_rebound: (c) => c.marks.rebound,
  marks_pending: (c) => c.marks.ambiguous + c.marks.orphaned,
  revisions_rebased: (c) => c.revisions.rebased,
  revisions_absorbed: (c) => c.revisions.absorbed,
  revisions_conflicted: (c) => c.revisions.conflicted,
  revisions_orphaned: (c) => c.revisions.orphaned,
};
const VIEWPORT = { w: 1440, h: 900 }; // 無視窗外殼的邏輯視窗大小

export function createUiModel(shell) {
  const open = new Set();
  const engine = () => shell.engine;
  const ui = {
    assistantCollapsed: null, // null：還沒初始化，取 app.yaml 的 assistant.start_collapsed
    fullscreen: false,
    speaker: null,
    selection: null, // 最近一次在畫面上選取的定位點 id
    pinsHidden: false,
    versionView: new Map(), // 筆記 id → 抽屜裡正在看的版本
    viewing: null, // 抽屜裡最近切換版本的筆記
    reloadReport: null, // 最近一次打開的對版預演報告（只在畫面上，不進記錄檔）
    custom: null, // M4：AI 視窗輸入框裡還沒送出的自訂訊息（只在畫面上）
  };
  // kickoff 回報的六項，依 docs/07 的順序
  const KICKOFF_FIELDS = ['role', 'context', 'capability', 'assumptions', 'blockers', 'next'];
  const lastFact = (type) => [...(engine().log?.facts ?? [])].reverse().find((f) => f.type === type) ?? null;

  const assistantCollapsed = () => ui.assistantCollapsed ?? (engine().config.app?.assistant?.start_collapsed ?? true);
  const layout = () => layoutPanels({ viewport: VIEWPORT, assistant: { collapsed: assistantCollapsed() }, drawerOpen: open.has('notes_drawer'), timelineOpen: open.has('timeline'), fullscreen: ui.fullscreen });
  const participant = (id) => engine().state.meeting?.participants.find((p) => p.id === id);

  function hotkeyAction(id) {
    const hk = engine().config.hotkeys?.actions?.[id];
    if (!hk) throw new Error(`hotkeys.yaml 沒有動作 ${id}`);
    return hk;
  }

  function withSpeaker(actor) {
    const sp = ui.speaker;
    if (sp && sp !== actor.id && !actor.on_behalf_of) return { ...actor, on_behalf_of: sp };
    return actor;
  }

  function widgetModel(widget, part) {
    if (widget === 'config_map') {
      return {
        items: engine().configMap().map((e) => ({
          key: e.file,
          label: e.file,
          text: `${e.file}　${LAYER_LABEL[e.layer] ?? e.layer}　${e.valid ? '合法' : '不合法'}${e.overridden ? '　已被這場會議覆寫' : ''}`,
        })),
      };
    }
    if (widget === 'ai_window' && part === 'quick_actions') {
      return { items: engine().config.quick_actions.map((q) => ({ key: q.id, label: q.label, text: q.label })) };
    }
    // ── M4：AI 視窗與會議準備畫面 ──
    if (widget === 'ai_window' && part === 'custom_input') return { items: ui.custom ? [{ key: 'custom', label: 'custom', text: ui.custom }] : [] };
    if (widget === 'ai_window' && part === 'minutes_list') {
      return { items: Object.values(engine().state.notes).filter((n) => n.kind === 'minutes').map((n) => ({ key: n.id, label: n.slide ? `第 ${n.slide.index} 頁` : '整場', text: n.body })) };
    }
    if ((widget === 'ai_window' || widget === 'assistant') && part === 'answer') {
      // 最近一輪的回答：AI 用 answer_submit 送出的優先，沒有就用這一輪的文字（串流結束後的全文）
      const turns = Object.values(engine().state.turns).filter((t) => t.answered || t.answer);
      const t = turns[turns.length - 1];
      return { items: t ? [{ key: t.id, label: t.answered?.status ?? t.stop ?? '', text: t.answered?.answer ?? t.answer }] : [] };
    }
    if (widget === 'setup' && part === 'kickoff_report') {
      const f = lastFact('agent.ready');
      if (!f) return { items: [] };
      return { items: KICKOFF_FIELDS.map((k) => ({ key: k, label: k, text: Array.isArray(f.data[k]) ? f.data[k].join('；') || '（無）' : f.data[k] })) };
    }
    if (widget === 'pin') {
      return { items: Object.values(engine().state.marks).filter((m) => m.status === 'bound').map((m) => ({ key: m.id, label: m.id, text: m.anchor.target.text.exact })) };
    }
    if (widget === 'notes_drawer') {
      const notes = Object.values(engine().state.notes).filter(isUserNote);
      if (part === 'note_body') {
        const n = engine().state.notes[ui.viewing] ?? notes[notes.length - 1];
        if (!n) return { items: [] };
        const v = ui.versionView.get(n.id) ?? n.version;
        const body = n.versions.find((x) => x.version === v)?.body ?? n.body;
        return { items: [{ key: n.id, label: `v${v}`, text: body }] };
      }
      return { items: notes.map((n) => ({ key: n.id, label: `${n.id} v${n.version}`, text: n.body })) };
    }
    if (widget === 'speaker_switch') {
      const sp = ui.speaker ?? engine().state.meeting?.operator;
      return { items: [{ key: sp, label: participant(sp)?.display ?? sp, text: participant(sp)?.display ?? sp }] };
    }
    if (widget === 'reload_report') {
      const rep = ui.reloadReport;
      if (!rep) return { items: [] };
      if (part && REPORT_PARTS[part]) return { badge: REPORT_PARTS[part](rep.counts), items: [] };
      return {
        items: [
          ...rep.marks.map((m) => ({ key: m.id, label: m.status, text: `${m.text} → ${m.new_text ?? '（待安置）'}` })),
          ...rep.revisions.map((r) => ({ key: r.id, label: r.decision, text: r.summary })),
        ],
      };
    }
    if (widget === 'assistant' && part === 'pending_badge') return { badge: engine().pendingItems().length, items: [] };
    if (widget === 'pending_tray') return { items: engine().pendingItems().map((x) => ({ key: x.id, label: x.kind, text: x.text })) };
    if (widget === 'timeline') {
      const tl = timelineModel(engine().log?.facts ?? []);
      return { lanes: tl.lanes, items: part === 'events' ? tl.events.map((e) => ({ key: String(e.seq), label: e.type, text: e.type })) : tl.lanes.map((l) => ({ key: l, label: l, text: l })) };
    }
    return { items: [] };
  }

  function isVisible(widget) {
    if (widget === 'assistant') return true; // 收起時仍是一個點
    if (widget === 'speaker_switch') return !assistantCollapsed();
    if (widget === 'deck') return Boolean(engine().state.deck);
    if (widget === 'pin') return !ui.pinsHidden;
    if (widget === 'setup') return open.has('setup') || ['setup', 'prepare'].includes(engine().phase);
    return open.has(widget);
  }

  function rectOf(widget) {
    const l = layout();
    // 樣式面板、待安置匣是小助手展開後的內容，外框與小助手相同
    return { assistant: l.assistant, style_panel: l.assistant, pending_tray: l.assistant, notes_drawer: l.drawer, timeline: l.timeline }[widget] ?? null;
  }

  function checkNotIntersecting(widget, anchorId) {
    const e = engine();
    const m = e.state.marks[anchorId];
    if (!m) return [`${widget} not_intersecting：沒有定位點 ${anchorId}`];
    if (!e.resolveIn(e.workDoc(), m.anchor)) return [`${widget} not_intersecting：定位點 ${anchorId} 在工作副本解析不到元素`];
    const rect = rectOf(widget);
    if (!rect) return [`無視窗外殼沒有 ${widget} 的版面模型`];
    return intersects(rect, layout().deck) ? [`${widget} 的外框與投影片區域相交（版面模型）`] : [];
  }

  return {
    // do_ui：回傳 engine.dispatch 的結果（沒有發 intent 的動作回傳 null）
    perform(d, actor) {
      const t = d.target || {};
      if (t.action?.startsWith('quick-action:')) {
        open.add('ai_window');
        // 按下按鈕時帶入輸入框裡的自訂訊息與目前選取的元素（docs/07「快捷按鈕」第 1、2 步）
        const custom = d.text ?? ui.custom ?? null;
        ui.custom = null;
        const e = engine();
        const data = { quick_action: t.action.slice('quick-action:'.length), custom };
        if (ui.selection && e.state.marks[ui.selection]) data.anchor = ui.selection;
        return e.dispatch({ type: 'ai.ask', actor: withSpeaker(actor), data });
      }
      if (d.ui === 'type' && t.widget === 'ai_window' && t.part === 'custom_input') {
        ui.custom = d.text;
        if (!d.submit) return null;
        const custom = ui.custom;
        ui.custom = null;
        return engine().dispatch({ type: 'ai.ask', actor: withSpeaker(actor), data: { target_role: 'responder', text: custom } });
      }
      // 小助手的提問框：對選取的元素發問（沒有選取時對目前這一頁），送給回答者
      if (d.ui === 'type' && t.widget === 'assistant' && t.part === 'ask_input') {
        if (!d.submit) return null;
        const e = engine();
        const data = { target_role: 'responder', text: d.text };
        if (ui.selection && e.state.marks[ui.selection]) data.anchor = ui.selection;
        return e.dispatch({ type: 'ai.ask', actor: withSpeaker(actor), data });
      }
      // 會議準備畫面：貼上交接內容（存成 handoff/，不產生事實）
      if (d.ui === 'type' && t.widget === 'setup' && t.part === 'handoff_paste') {
        if (!d.submit) return null;
        engine().importHandoff({ text: d.text, source: 'paste' });
        return null;
      }
      if (t.action) {
        const hk = hotkeyAction(t.action);
        if (hk.intent) return engine().dispatch({ type: hk.intent, actor: withSpeaker(actor), data: hk.data ?? {} });
        const [widget, verb] = String(hk.ui).split('.');
        if (widget === 'assistant' && verb === 'toggle') { ui.assistantCollapsed = !assistantCollapsed(); return null; }
        if (widget === 'presentation') {
          ui.fullscreen = !ui.fullscreen;
          if (ui.fullscreen) ui.assistantCollapsed = true; // 全螢幕播放時小助手縮成一個點
          return null;
        }
        if (widget === 'pins' && verb === 'toggle') { ui.pinsHidden = !ui.pinsHidden; return null; }
        if (verb === 'toggle') { if (open.has(widget)) open.delete(widget); else open.add(widget); return null; }
        if (widget === 'assistant') { ui.assistantCollapsed = false; return null; }
        open.add(widget);
        return null;
      }
      if (d.ui === 'select' && t.widget === 'speaker_switch') {
        if (!participant(d.value)) throw new Error(`與會者裡沒有 ${d.value}`);
        ui.speaker = d.value;
        return null;
      }
      if (d.ui === 'select' && t.widget === 'notes_drawer' && t.part === 'version_switch') {
        const n = engine().state.notes[t.item];
        if (!n) throw new Error(`沒有筆記 ${t.item}`);
        if (!n.versions.some((v) => v.version === d.value)) throw new Error(`筆記 ${t.item} 沒有第 ${d.value} 版`);
        ui.versionView.set(n.id, d.value);
        ui.viewing = n.id;
        return null; // 只是檢視，不產生任何記錄
      }
      if (d.ui === 'click' && t.anchor) {
        // 選取模式下點一個元素：當下算定位點，發出 mark.create
        const anchor = shell.deck.anchorFor({ slide: t.anchor.slide, text: t.anchor.text, nth: t.anchor.nth ?? 0 });
        if (!anchor) throw new Error(`畫面上找不到文字「${t.anchor.text}」`);
        const r = engine().dispatch({ type: 'mark.create', actor: withSpeaker(actor), data: { anchor } });
        const f = r.facts?.find((x) => x.type === 'mark.created');
        if (f) ui.selection = f.subject.anchor;
        return r;
      }
      if (d.ui === 'type' && t.widget === 'assistant' && t.part === 'note_input') {
        if (!d.submit) return null;
        const e = engine();
        const data = ui.selection && e.state.marks[ui.selection] ? { anchor: ui.selection, body: d.text } : { slide: e.state.deck?.current?.index, body: d.text };
        return e.dispatch({ type: 'note.create', actor: withSpeaker(actor), data });
      }
      // ── M3：樣式面板（拖曳是預覽，不落地；放開才提出並套用一筆修訂）──
      if (d.ui === 'click' && t.widget === 'assistant' && t.part === 'style') {
        ui.assistantCollapsed = false;
        open.add('style_panel');
        return null;
      }
      if (d.ui === 'drag' && t.widget === 'style_panel') {
        const e = engine();
        const prop = { font_size: 'font-size', color: 'color' }[t.part];
        if (!prop) throw new Error(`樣式面板沒有 ${t.part}`);
        const m = e.state.marks[ui.selection];
        if (!m) throw new Error('樣式面板需要先選取一個元素');
        const el = e.resolveIn(e.workDoc(), m.anchor);
        if (!el) throw new Error(`定位點 ${m.id} 在工作副本解析不到元素`);
        const op = { op: 'set_style', target: { anchor: m.id }, prop, before: readOpValue(el, { op: 'set_style', prop }), after: String(d.value) };
        if (d.hold) { shell.setPreviewOps([op]); return null; } // 訊號 rev.preview：只改頁面，不進記錄檔
        shell.setPreviewOps([]);
        const r = e.dispatch({ type: 'rev.propose', actor: withSpeaker(actor), base_seq: e.head, data: { summary: `${prop} 改成 ${d.value}`, ops: [op] } });
        const f = r.facts?.find((x) => x.type === 'rev.proposed');
        if (!f) return r;
        return e.dispatch({ type: 'rev.apply', actor: withSpeaker(actor), data: { rev: f.subject.rev } });
      }
      // AI 視窗：接受或拒絕一筆提案
      if (d.ui === 'click' && t.widget === 'ai_window' && (t.part === 'accept' || t.part === 'reject')) {
        const type = t.part === 'accept' ? 'rev.apply' : 'rev.reject';
        return engine().dispatch({ type, actor: withSpeaker(actor), data: { rev: t.item, ...(type === 'rev.reject' && { reason: null }) } });
      }
      // 時間軸：游標拖到某個 checkpoint，在另一個唯讀檢視預覽那個時間點；正在投影的畫面不動
      if (d.ui === 'drag' && t.widget === 'timeline' && t.part === 'scrubber') {
        const e = engine();
        const to = d.to || {};
        let seq = null;
        if (to.part === 'checkpoint') seq = e.state.checkpoint_states[to.item]?.seq ?? null;
        else if (to.part === 'event') seq = Number(to.item);
        if (!Number.isInteger(seq)) throw new Error(`時間軸上找不到 ${to.part} ${to.item}`);
        open.add('timeline');
        shell.surface.previewSeq = seq;
        if (d.hold) open.add('preview');
        else { open.delete('preview'); shell.surface.previewSeq = null; }
        return null;
      }
      // 來源更新的提示：打開對版預演報告（不寫任何記錄）
      if (d.ui === 'click' && t.widget === 'deck' && t.part === 'source_changed_notice') {
        ui.reloadReport = engine().previewReload();
        open.add('reload_report');
        return null;
      }
      if (d.ui === 'click' && t.widget === 'reload_report' && t.part === 'confirm') {
        const r = engine().dispatch({ type: 'deck.reload', actor: withSpeaker(actor), data: { confirm: true } });
        open.delete('reload_report');
        return r;
      }
      if (d.ui === 'click' && t.widget === 'assistant' && t.part === 'pending_badge') {
        ui.assistantCollapsed = false;
        open.add('pending_tray');
        return null;
      }
      if (t.widget && t.part && d.ui === 'click') {
        // 點元件上的部位：在 setup 上點 config_map 就是打開設定檔地圖
        open.add(t.part);
        return null;
      }
      throw new Error(`無視窗外殼不支援這個畫面動作：${YAML.stringify(d).trim()}`);
    },

    // expect_ui：回傳失敗原因陣列
    check(u) {
      const unsupported = Object.keys(u).filter((k) => !SUPPORTED.has(k));
      if (unsupported.length) return [`無視窗外殼不支援畫面檢查：${unsupported.join('、')}`];
      const out = [];
      const visible = isVisible(u.widget);
      const model = widgetModel(u.widget, u.part);
      const subject = model.items;
      if (u.item !== undefined) {
        const it = subject.find((x) => x.key === u.item);
        const itemVisible = Boolean(it) && visible && !(u.widget === 'pin' && ui.pinsHidden);
        if (u.visible !== undefined && itemVisible !== u.visible) out.push(`${u.widget} 的項目 ${u.item} visible 應為 ${u.visible}`);
        if (!it) { if (u.visible !== false) out.push(`${u.widget} 沒有項目 ${u.item}`); return out; }
        if (u.text !== undefined) { const r = checkMatcher(it.text, u.text); if (r) out.push(`${u.widget}/${u.item} 的文字：${r}`); }
        return out;
      }
      if (u.visible !== undefined && visible !== u.visible) out.push(`${u.widget} visible 應為 ${u.visible}，實際 ${visible}`);
      if (u.collapsed !== undefined) {
        if (u.widget !== 'assistant') out.push(`無視窗外殼只有 assistant 有 collapsed`);
        else if (assistantCollapsed() !== u.collapsed) out.push(`assistant collapsed 應為 ${u.collapsed}，實際 ${assistantCollapsed()}`);
      }
      if (u.fullscreen !== undefined && ui.fullscreen !== u.fullscreen) out.push(`${u.widget} fullscreen 應為 ${u.fullscreen}，實際 ${ui.fullscreen}`);
      if (u.not_intersecting !== undefined) out.push(...checkNotIntersecting(u.widget, u.not_intersecting));
      if (u.lanes) {
        if (JSON.stringify(model.lanes) !== JSON.stringify(u.lanes)) out.push(`${u.widget} 的泳道應為 ${JSON.stringify(u.lanes)}，實際 ${JSON.stringify(model.lanes)}`);
      }
      if (u.labels) {
        if (!visible) out.push(`${u.widget} 沒有開著`);
        const got = subject.map((x) => x.label);
        if (JSON.stringify(got) !== JSON.stringify(u.labels)) out.push(`${u.widget}${u.part ? `/${u.part}` : ''} 的標籤應為 ${JSON.stringify(u.labels)}，實際 ${JSON.stringify(got)}`);
      }
      if (u.count !== undefined) { const r = checkMatcher(subject.length, u.count); if (r) out.push(`${u.widget} 的項目數：${r}`); }
      if (u.badge !== undefined) {
        if (model.badge === undefined) out.push(`${u.widget}${u.part ? `/${u.part}` : ''} 沒有徽章`);
        else { const r = checkMatcher(model.badge, u.badge); if (r) out.push(`${u.widget}${u.part ? `/${u.part}` : ''} 的徽章：${r}`); }
      }
      if (u.text !== undefined) { const r = checkMatcher(subject.map((x) => x.text).join('\n'), u.text); if (r) out.push(`${u.widget} 的文字：${r}`); }
      return out;
    },

    isOpen: (w) => open.has(w),
    configMapFiles: () => widgetModel('config_map').items.map((x) => x.key).sort(),
    layout,
  };
}
