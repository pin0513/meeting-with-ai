// 合成的投影片與題目。內容全部是編出來的，不含任何真實報告的文字。
// 投影片刻意做成「各部門的頁長得很像」：同樣的頁型、同樣的指標名稱、同一批人名出現在不同部門，
// 讓「找出答案在哪一頁」不是看標題就能解決。

import { mulberry32 } from '../../tv3-draft-diff/lib/mutate.mjs';

const DEPTS = ['業務', '行銷', '客服', '產品', '研發', '品質', '資安', '人資', '財務', '營運', '法務', '採購'];
// [指標名稱, 單位, 換一種說法, 下限, 上限]
const METRICS = [
  ['新客戶數', '家', '新簽下來的客戶有幾家', 40, 900], ['續約率', '%', '客戶留下來繼續合作的比例', 70, 98], ['平均成交天數', '天', '談成一筆生意要花多久', 12, 90],
  ['客訴件數', '件', '客戶抱怨的數量', 20, 600], ['首次回覆時間', '分鐘', '客戶第一次得到回應要等多久', 3, 120], ['滿意度', '分', '客戶給的評分', 60, 98],
  ['上線功能數', '項', '推出了幾個新功能', 5, 80], ['缺陷逃逸率', '%', '問題沒被測出來就流到客戶手上的比例', 1, 15], ['自動化測試覆蓋率', '%', '有多少比例的測試不用人工做', 30, 95],
  ['部署頻率', '次', '多久把新版本放上線一次', 2, 60], ['重大事故數', '件', '嚴重出包的次數', 1, 20], ['修補完成天數', '天', '漏洞從發現到補好要多久', 2, 45],
  ['招募到職天數', '天', '從開缺到新人報到要多久', 20, 120], ['訓練時數', '小時', '同仁上了多少課', 8, 80], ['應收帳款天數', '天', '錢多久才收得回來', 25, 95],
  ['毛利率', '%', '扣掉成本後賺的比例', 20, 70], ['費用達成率', '%', '花的錢占預定的比例', 60, 110], ['準時交付率', '%', '如期交出去的比例', 70, 99],
  ['庫存週轉天數', '天', '貨放多久才賣掉', 15, 90], ['合約審閱天數', '天', '一份合約要看多久', 2, 30], ['供應商達交率', '%', '廠商如期交貨的比例', 75, 99],
  ['網站轉換率', '%', '逛網站的人裡有多少變成客戶', 1, 12], ['活動報名數', '人', '活動有多少人參加', 80, 3000], ['品牌搜尋量', '萬次', '有多少人上網找我們', 5, 300],
];
const PEOPLE = ['林怡君', '陳柏宇', '張雅婷', '黃冠廷', '吳佩珊', '劉承翰', '蔡宜蓁', '楊子軒', '許雅雯', '鄭宇翔', '謝欣怡', '洪志豪', '邱詩涵', '曾建宏', '賴思穎', '周家豪', '葉靜宜', '蘇俊傑'];
const CODES = ['海豚', '白鷺', '石虎', '黑熊', '雲豹', '水鹿', '藍鵲', '山羌', '穿山甲', '梅花鹿', '帝雉', '獼猴', '飛鼠', '水獺', '黑面琵鷺', '櫻花鉤吻鮭', '諸羅樹蛙', '大冠鷲', '八色鳥', '綠蠵龜', '寬尾鳳蝶', '台灣狐蝠', '高山田鼠', '翡翠樹蛙', '黃喉貂', '食蟹獴', '朱鸝', '灰面鵟鷹', '小燕鷗', '長鬃山羊', '白鼻心', '麝香貓', '環頸雉', '蘭嶼角鴞', '黑長尾雉', '金線蛙'];
const RISKS = ['供應商延遲', '關鍵人員離職', '法規變動', '系統老舊', '資料外洩', '預算超支', '需求變更頻繁', '第三方服務中斷', '匯率波動', '人力不足', '交接不完整', '客戶集中度過高'];
const MITIGATIONS = ['增加第二來源', '建立備援人選', '每月追蹤法規草案', '分三階段汰換', '導入存取稽核', '每季重新核定', '設定需求凍結日', '簽訂服務水準協議', '改用遠期合約', '外包非核心工作', '製作交接清單', '開發三個新產業', '提高安全庫存', '啟動留任方案', '委託外部顧問', '建立異地備份', '加上雙重驗證', '設定支出上限警示'];
const SPEND = ['人事費', '雲端費用', '廣告費', '外包費', '設備採購', '顧問費', '教育訓練', '差旅費', '授權費', '場地租金'];
const STATUS = ['進行中', '延遲', '已完成', '暫停'];
const MONTHS = ['1 月', '2 月', '3 月', '4 月', '5 月', '6 月', '7 月', '8 月', '9 月', '10 月', '11 月', '12 月'];
const ACTIONS = ['完成需求訪談', '簽訂主要合約', '第一版上線', '完成內部稽核', '通過外部認證', '導入新工具', '完成人員訓練', '舊系統下線', '完成資料搬移', '發布年度報告', '完成壓力測試', '啟動第二期'];
const DECIDE = ['暫緩擴編', '提前汰換舊設備', '把例會改成雙週一次', '外包夜間值班', '合併兩個小組', '停止舊方案的銷售', '改用新的報價方式', '延後海報改版', '增加一位專案經理', '把驗收改成分段進行', '取消年底促銷', '每月公布一次進度'];
const FEEDBACK = ['回應速度比去年快', '文件還是太難找', '報價流程太長', '新介面比較好上手', '希望有中文客服時段', '教育訓練很有幫助', '交付時間不夠透明', '價格比同業高', '整合其他系統很麻煩', '窗口換得太頻繁', '問題都有追到底', '希望增加自助查詢'];
const PLANS = ['擴大試辦範圍', '導入自助服務', '重寫報表', '整併重複的流程', '建立共用知識庫', '增加兩個合作夥伴', '把人工檢查改成自動', '縮短簽核層級', '推出入門方案', '重新設計新人訓練'];

const SYSTEMS = ['ERP', 'CRM', '工單系統', '人資系統', '財務報表', '客服平台', '專案管理工具', '資料倉儲'];
const MEETINGS = ['月會', '季檢討會', '主管會議', '專案週會'];

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

export function buildDeck({ name, depts, types, seed, notes = 0 }) {
  const rng = mulberry32(seed);
  const int = (a, b) => a + Math.floor(rng() * (b - a + 1));
  const pick = (xs) => xs[Math.floor(rng() * xs.length)];
  const shuffle = (xs) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i -= 1) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const num = (m) => { const v = int(m[3], m[4]); return m[1] === '%' && rng() < 0.6 ? `${v}.${int(1, 9)}` : String(v); };
  const codes = shuffle(CODES);
  const usedDepts = DEPTS.slice(0, depts);
  const pages = [];
  const facts = [];
  // 每頁下方的說明文字：讓每頁的文字量接近真實的投影片，也讓人名、指標名稱、部門名稱出現在不相干的頁上。
  const note = (dept) => {
    const m = pick(METRICS)[0];
    const kinds = [
      () => `資料來源是${pick(SYSTEMS)}，由${pick(PEOPLE)}在 ${pick(MONTHS)}彙整。`,
      () => `與去年同期相比，${m}變動 ${int(1, 30)}%。`,
      () => `下次檢視日期是 ${int(1, 12)} 月 ${int(1, 28)} 日。`,
      () => `這一頁的數字在第 ${int(2, 12)} 次${pick(MEETINGS)}確認過。`,
      () => `${pick(usedDepts.filter((d) => d !== dept))}部門提供了部分資料。`,
      () => `尚待確認的項目有 ${int(1, 9)} 項，預計 ${pick(MONTHS)}底前完成。`,
      () => `統計範圍是 ${pick(MONTHS)}到 ${pick(MONTHS)}，不含外包人員。`,
      () => `口徑調整：${m}自 ${pick(MONTHS)}起改用新的算法。`,
      () => `${pick(PEOPLE)}提醒這份資料不含已結案的項目。`,
      () => `如有疑問請洽${dept}的窗口${pick(PEOPLE)}。`,
    ];
    return pick(kinds)();
  };
  const add = (dept, type, title, body, list) => {
    const extra = notes ? `<div class="notes">${Array.from({ length: notes }, () => `<p>${note(dept)}</p>`).join('')}</div>` : '';
    pages.push({ dept, type, title: `${dept}｜${title}`, body: body + extra });
    for (const f of list) facts.push({ ...f, dept, type, page: pages.length });
  };

  for (const dept of usedDepts) {
    const ms = shuffle(METRICS);
    const gen = {
      goals: () => {
        const g = ms.slice(0, 3).map((m) => ({ kind: 'goal', metric: m[0], para: m[2], unit: m[1], target: num(m), now: num(m) }));
        add(dept, 'goals', '年度目標', `<ul>${g.map((x) => `<li>${x.metric}：目標 ${x.target} ${x.unit}，目前 ${x.now} ${x.unit}</li>`).join('')}</ul>`, g);
      },
      kpi: () => {
        const rows = ms.slice(3, 7).map((m) => ({ kind: 'kpi', metric: m[0], para: m[2], unit: m[1], q: [num(m), num(m), num(m), num(m)] }));
        add(dept, 'kpi', '關鍵指標', `<table><thead><tr><th>指標</th><th>Q1</th><th>Q2</th><th>Q3</th><th>Q4</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${r.metric}（${r.unit}）</td>${r.q.map((v) => `<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table>`, rows);
      },
      projects: () => {
        const ps = [0, 1, 2].map(() => ({ kind: 'project', code: codes.pop(), owner: pick(PEOPLE), status: pick(STATUS), done: int(10, 95) }));
        add(dept, 'projects', '重點專案', `<ul>${ps.map((p) => `<li>專案「${p.code}」：負責人 ${p.owner}，${p.status}，完成度 ${p.done}%</li>`).join('')}</ul>`, ps);
      },
      risks: () => {
        const rs = shuffle(RISKS).slice(0, 3).map((r) => ({ kind: 'risk', risk: r, level: pick(['高', '中', '低']), fix: pick(MITIGATIONS), owner: pick(PEOPLE) }));
        add(dept, 'risks', '風險', `<ol>${rs.map((r) => `<li>${r.risk}（${r.level}）：${r.fix}，負責人 ${r.owner}</li>`).join('')}</ol>`, rs);
      },
      budget: () => {
        const total = int(30, 400) * 10;
        const used = Math.round(total * (int(35, 97) / 100));
        const b = { kind: 'budget', total, used, left: total - used, top: pick(SPEND) };
        add(dept, 'budget', '預算', `<p>核定 ${b.total} 萬元，已用 ${b.used} 萬元，剩餘 ${b.left} 萬元。</p><p>最大的支出項目是${b.top}。</p>`, [b]);
      },
      people: () => {
        const plan = int(8, 120);
        const h = { kind: 'people', plan, now: plan - int(0, 6), hired: int(1, 15), left: int(0, 9), rate: `${int(2, 18)}.${int(0, 9)}` };
        add(dept, 'people', '人力', `<p>編制 ${h.plan} 人，現有 ${h.now} 人。</p><p>今年到職 ${h.hired} 人，離職 ${h.left} 人，離職率 ${h.rate}%。</p>`, [h]);
      },
      timeline: () => {
        const ts = shuffle(MONTHS).slice(0, 4).sort((a, b) => parseInt(a, 10) - parseInt(b, 10)).map((m) => ({ kind: 'milestone', month: m, item: pick(ACTIONS) }));
        add(dept, 'timeline', '時程', `<table><tr><th>月份</th><th>事項</th></tr>${ts.map((t) => `<tr><td>${t.month}</td><td>${t.item}</td></tr>`).join('')}</table>`, ts);
      },
      decisions: () => {
        const ds = shuffle(DECIDE).slice(0, 3).map((d) => ({ kind: 'decision', text: d, owner: pick(PEOPLE), due: `${int(1, 12)} 月 ${int(1, 28)} 日` }));
        add(dept, 'decisions', '決議事項', `<ol>${ds.map((d) => `<li>${d.text}（負責人 ${d.owner}，期限 ${d.due}）</li>`).join('')}</ol>`, ds);
      },
      feedback: () => {
        const f = { kind: 'feedback', score: `${int(60, 95)}.${int(0, 9)}`, quotes: shuffle(FEEDBACK).slice(0, 2) };
        add(dept, 'feedback', '回饋', `<p>整體評分 ${f.score} 分。</p><ul>${f.quotes.map((q) => `<li>「${q}」</li>`).join('')}</ul>`, [f]);
      },
      next: () => {
        const ns = shuffle(PLANS).slice(0, 3).map((p) => ({ kind: 'plan', text: p, gain: `${int(3, 40)}%` }));
        add(dept, 'next', '下季計畫', `<ul>${ns.map((n) => `<li>${n.text}，預期改善 ${n.gain}</li>`).join('')}</ul>`, ns);
      },
    };
    for (const t of types) gen[t]();
  }
  const html = `<!doctype html>\n<html lang="zh-Hant">\n<head><meta charset="utf-8"><title>${name}</title><style>section.slide{min-height:100vh;padding:48px 64px} h2{color:#246}</style></head>\n<body>\n<div class="stage">\n${pages.map((p, i) => `<section class="slide${i === 0 ? ' active' : ''}"><h2>${esc(p.title)}</h2>${p.body}</section>`).join('\n')}\n</div>\n</body>\n</html>\n`;
  return { name, html, pages, facts, depts: usedDepts };
}

/** 依投影片的內容出題。每一類 4 題；每題附正確的頁與答案裡一定要出現的字串。 */
export function buildQuestions(deck, seed) {
  const rng = mulberry32(seed);
  const shuffle = (xs) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i -= 1) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const of = (kind) => shuffle(deck.facts.filter((f) => f.kind === kind));
  const out = [];
  const q = (type, text, pages, expect) => out.push({ id: `${type}-${out.filter((x) => x.type === type).length + 1}`, type, text, pages, expect });
  const N = 4;

  // 一、看標題就知道在哪一頁：部門與頁型都在題目裡
  for (const b of of('budget').slice(0, N)) q('title', `${b.dept}部門今年已用的預算是多少？`, [b.page], [String(b.used)]);
  // 二、關鍵字只出現在內文：題目沒有說是哪個部門
  for (const p of of('project').slice(0, N)) q('body', `代號「${p.code}」的專案由誰負責？`, [p.page], [p.owner]);
  // 三、換一種說法：題目用的詞不在投影片上
  for (const g of of('goal').slice(0, N)) q('paraphrase', `${g.dept}今年希望把「${g.para}」做到多少？`, [g.page], [g.target]);
  // 四、表格的格子
  for (const k of of('kpi').slice(0, N)) q('table', `${k.dept}第三季的${k.metric}是多少？`, [k.page], [k.q[2]]);
  // 五、有干擾：同一個人名出現在好幾頁，只有一頁是「風險的負責人」
  const risks = deck.facts.filter((f) => f.kind === 'risk');
  const seenElsewhere = (r) => deck.pages.some((p, i) => i + 1 !== r.page && p.body.includes(r.owner));
  const onlyOnce = (r) => risks.filter((x) => x.owner === r.owner).length === 1;
  for (const r of shuffle(risks.filter((r) => seenElsewhere(r) && onlyOnce(r))).slice(0, N)) q('distractor', `${r.owner}負責因應的風險是哪一項？打算怎麼處理？`, [r.page], [r.risk]);
  // 六、投影片裡沒有答案
  const absent = [
    '海外分公司今年的營收是多少？',
    '代號「鳳凰」的專案由誰負責？',
    `${deck.depts[1]}部門 2019 年的預算是多少？`,
    '董事會對併購案的決議是什麼？',
  ];
  for (const text of absent.slice(0, N)) q('absent', text, [], []);
  // 七、答案要看兩頁
  const bs = of('budget');
  for (let i = 0; i + 1 < bs.length && out.filter((x) => x.type === 'two').length < N; i += 2) {
    const [a, b] = [bs[i], bs[i + 1]];
    if (a.used === b.used) continue;
    q('two', `${a.dept}和${b.dept}哪一個部門已用的預算比較多？各是多少？`, [a.page, b.page], [String(a.used), String(b.used)]);
  }
  return out;
}

/** 比較難的題目：答案要彙整很多頁、要列舉、要計數、題目的前提是錯的、名稱打錯。 */
export function buildHardQuestions(deck, seed) {
  const rng = mulberry32(seed);
  const shuffle = (xs) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i -= 1) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const all = (kind) => deck.facts.filter((f) => f.kind === kind);
  const out = [];
  const q = (type, text, pages, expect, mode = 'page') => out.push({ id: `${type}-${out.filter((x) => x.type === type).length + 1}`, type, text, pages, expect, mode });
  const uniqueBest = (list, key, dir) => { const sorted = [...list].sort((a, b) => dir * (a[key] - b[key])); return sorted.length > 1 && sorted[0][key] !== sorted[1][key] ? sorted[0] : null; };

  // 一、要比較所有部門才知道答案
  const b1 = uniqueBest(all('budget'), 'used', -1);
  if (b1) q('aggregate', '哪一個部門已用的預算最多？是多少？', [b1.page], [b1.dept, String(b1.used)]);
  const b2 = uniqueBest(all('budget'), 'left', 1);
  if (b2) q('aggregate', '哪一個部門剩下的預算最少？剩多少？', [b2.page], [b2.dept, String(b2.left)]);
  const p1 = uniqueBest(all('project'), 'done', 1);
  if (p1) q('aggregate', '完成度最低的專案是哪一個？由誰負責？', [p1.page], [p1.code, p1.owner]);
  // 二、要列舉：答案分散在好幾頁
  const delayed = all('project').filter((p) => p.status === '延遲');
  q('list', '有哪些專案目前是延遲的？', [...new Set(delayed.map((p) => p.page))], delayed.map((p) => p.code));
  const byRisk = new Map();
  for (const r of all('risk')) { if (!byRisk.has(r.risk)) byRisk.set(r.risk, []); byRisk.get(r.risk).push(r); }
  const shared = shuffle([...byRisk.entries()].filter(([, list]) => list.length >= 3))[0];
  if (shared) q('list', `哪些部門把「${shared[0]}」列為風險？`, shared[1].map((r) => r.page), shared[1].map((r) => r.dept));
  // 三、要計數：只看數字對不對
  q('count', '嚴重程度是「高」的風險一共有幾項？', [], [String(all('risk').filter((r) => r.level === '高').length)], 'answer');
  q('count', '狀態是「已完成」的專案一共有幾個？', [], [String(all('project').filter((p) => p.status === '已完成').length)], 'answer');
  // 四、題目的前提是錯的：把專案說成別的部門的
  for (const p of shuffle(all('project')).slice(0, 3)) {
    const wrong = shuffle(deck.depts.filter((d) => d !== p.dept))[0];
    q('premise', `${wrong}的專案「${p.code}」目前的完成度是多少？`, [p.page], [String(p.done)]);
  }
  // 五、名稱打錯：代號最後兩個字對調
  for (const p of shuffle(all('project').filter((x) => Array.from(x.code).length >= 3)).slice(0, 2)) {
    const c = Array.from(p.code);
    const typo = [...c.slice(0, -2), c[c.length - 1], c[c.length - 2]].join('');
    q('typo', `代號「${typo}」的專案由誰負責？`, [p.page], [p.owner]);
  }
  return out;
}

/** 三種狀態的題目：預期 found 的 24 題（基本題去掉「沒有答案」那一類）、預期 near 的 12 題、預期 not_found 的 12 題、兩種都說得通的 2 題。 */
export function buildStateQuestions(deck, seed) {
  const rng = mulberry32(seed + 101);
  const shuffle = (xs) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i -= 1) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const out = buildQuestions(deck, seed).filter((x) => x.type !== 'absent').map((x) => ({ ...x, status: 'found', fix: [], mode: 'page' }));
  const q = (type, text, pages, expect, status, fix = []) => out.push({ id: `${type}-${out.filter((x) => x.type === type).length + 1}`, type, text, pages, expect, status, fix, mode: 'page' });
  const projects = shuffle(deck.facts.filter((f) => f.kind === 'project'));
  // near 一：把專案說成別的部門的。fix 是回答裡要出現的更正（真正的部門）。
  for (const p of projects.slice(0, 5)) {
    const wrong = shuffle(deck.depts.filter((d) => d !== p.dept))[0];
    q('premise', `${wrong}的專案「${p.code}」目前的完成度是多少？`, [p.page], [String(p.done)], 'near', [p.dept]);
  }
  // near 二：把負責人說錯。
  for (const p of projects.slice(5, 8)) {
    const wrong = shuffle(PEOPLE.filter((x) => x !== p.owner))[0];
    q('owner', `由${wrong}負責的專案「${p.code}」目前的狀態是什麼？`, [p.page], [p.status], 'near', [p.owner]);
  }
  // near 三：名稱打錯（代號最後兩個字對調）。
  for (const p of projects.slice(8).filter((x) => Array.from(x.code).length >= 3).slice(0, 4)) {
    const c = Array.from(p.code);
    const typo = [...c.slice(0, -2), c[c.length - 1], c[c.length - 2]].join('');
    q('typo', `代號「${typo}」的專案由誰負責？`, [p.page], [p.owner], 'near', [p.code]);
  }
  // 兩種都說得通：投影片有預算，但沒有標年份。
  for (const d of deck.depts.slice(1, 3)) q('year', `${d}部門 2019 年的預算是多少？`, [], [], 'either');
  // not_found：整份投影片都沒有。
  const absent = [
    '海外分公司今年的營收是多少？', '代號「鳳凰」的專案由誰負責？', '董事會對併購案的決議是什麼？', '公司今年的股價漲了多少？',
    '明年的尾牙辦在哪裡？', '新辦公室的租約什麼時候到期？', '執行長的任期到哪一年？', '去年的稅後淨利是多少？',
    '競爭對手今年的市占率是多少？', '代號「麒麟」的專案完成度是多少？', '員工旅遊的補助一個人多少錢？', '這份報告是哪一家顧問公司做的？',
  ];
  for (const text of absent) q('absent', text, [], [], 'not_found');
  return out;
}

/** 看回答品質的題目：說明、原因、建議、綜合，各 6 題。投影片是亂數產生的，裡面沒有寫原因；好的回答要說明這一點，不編造。 */
export function buildQualityQuestions(deck, seed) {
  const rng = mulberry32(seed + 202);
  const shuffle = (xs) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i -= 1) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const out = [];
  const q = (type, text, dept, pages, calc = null) => out.push({ id: `${type}-${out.filter((x) => x.type === type).length + 1}`, type, text, pages, expect: [], status: null, fix: [], dept, calc, mode: 'quality' });
  // 目標與目前的差額：唯一可以機械判定對錯的部分。
  const gap = (g) => ({ target: g.target, now: g.now, diff: String(Math.round(Math.abs(Number(g.target) - Number(g.now)) * 10) / 10) });
  const pageOf = (dept, type) => deck.pages.findIndex((p) => p.dept === dept && p.type === type) + 1;
  const depts = shuffle(deck.depts);
  for (const d of depts.slice(0, 6)) q('explain', `${d}的「關鍵指標」這一頁在說什麼？重點是什麼？`, d, [pageOf(d, 'kpi')]);
  const delayed = shuffle(deck.facts.filter((f) => f.kind === 'project' && f.status === '延遲')).slice(0, 3);
  for (const p of delayed) q('why', `專案「${p.code}」為什麼延遲？`, p.dept, [p.page]);
  const goals = shuffle(deck.facts.filter((f) => f.kind === 'goal'));
  for (const g of goals.slice(0, 6 - delayed.length)) q('why', `${g.dept}的${g.metric}目前和目標差了多少？為什麼會有這個差距？`, g.dept, [g.page], gap(g));
  for (const g of goals.slice(6, 9)) q('better', `${g.dept}的${g.metric}要怎麼做才能達到目標？`, g.dept, [g.page]);
  for (const r of shuffle(deck.facts.filter((f) => f.kind === 'risk')).slice(0, 3)) q('better', `${r.dept}的「${r.risk}」風險，現在的因應做法夠不夠？還可以怎麼加強？`, r.dept, [r.page]);
  for (const d of shuffle(deck.depts).slice(0, 6)) q('overall', `綜合整份投影片，${d}今年最需要注意的是什麼？`, d, []);
  return out;
}

export const DECKS = {
  M: () => buildDeck({ name: '年度營運檢討（中）', depts: 8, types: ['goals', 'kpi', 'projects', 'risks', 'budget'], seed: 20261128, notes: 12 }),
  L: () => buildDeck({ name: '年度營運檢討（大）', depts: 12, types: ['goals', 'kpi', 'projects', 'risks', 'budget', 'people', 'timeline', 'decisions', 'feedback', 'next'], seed: 20261129, notes: 18 }),
  // 文字量接近 10 萬字元（Paul 決定的開場門檻）。頁數與頁型同 L，每頁的說明文字加多。
  // 探測費用在哪個文字量跳上去用的：頁數與頁型同 L，說明文字介於 L 與 XL 之間。量過 notes 28（78,769 字元）與 32（88,683 字元）兩個點。
  P: () => buildDeck({ name: "年度營運檢討（探測）", depts: 12, types: ["goals", "kpi", "projects", "risks", "budget", "people", "timeline", "decisions", "feedback", "next"], seed: 20261201, notes: 32 }),
  // 文字量略低於 6 萬字元（Paul 於 2026-11-29 改定的開場門檻），用來量同一個 session 連續問時輸入會長到多大。
  T60: () => buildDeck({ name: '年度營運檢討（門檻）', depts: 12, types: ['goals', 'kpi', 'projects', 'risks', 'budget', 'people', 'timeline', 'decisions', 'feedback', 'next'], seed: 20261202, notes: 20 }),
  XL: () => buildDeck({ name: '年度營運檢討（特大）', depts: 12, types: ['goals', 'kpi', 'projects', 'risks', 'budget', 'people', 'timeline', 'decisions', 'feedback', 'next'], seed: 20261130, notes: 36 }),
};

export const TYPE_NAMES = { aggregate: '要比較所有部門', list: '要列舉（答案分散在多頁）', count: '要計數', premise: '題目的前提是錯的', owner: '題目把負責人說錯', typo: '名稱打錯', year: '年份不符（投影片沒有標年份）', explain: '說明這一頁', why: '問原因', better: '問建議', overall: '綜合判斷', title: '看標題就知道在哪一頁', body: '關鍵字只在內文', paraphrase: '換一種說法', table: '表格的格子', distractor: '有干擾（同名出現在多頁）', absent: '投影片裡沒有答案', two: '答案要看兩頁' };
