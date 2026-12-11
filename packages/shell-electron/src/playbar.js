// 純播放的浮動工具列：結束播放、放大鏡（開關與倍率）、AI 頭像。放大鏡開著時整條保持亮著，提醒現在是放大狀態。
const $ = (id) => document.getElementById(id);
const send = (a, d) => window.mwai.send(a, d);
$('btn-play-drift').onclick = () => send('drift.show');
$('btn-play-exit').onclick = () => send('mode.set', 'play'); // 播放中再按一次「播放」＝回到原本的模式
$('btn-play-magnify').onclick = () => send('magnify.toggle');
$('btn-play-in').onclick = () => send('magnify.in');
$('btn-play-out').onclick = () => send('magnify.out');
$('btn-play-avatar').onclick = () => send('avatar.visibility');
window.mwai.onState((s) => {
  $('btn-play-drift').hidden = !s.drift?.sot;
  const on = s.magnify > 1;
  $('btn-play-magnify').classList.toggle('active', on);
  $('bar').classList.toggle('on', on);
  $('level').textContent = `${on ? s.magnify : 1}×`;
  $('btn-play-out').disabled = !on;
  $('btn-play-avatar').classList.toggle('active', Boolean(s.avatarVisible));
  $('btn-play-avatar').disabled = !s.aiEnabled;
  $('btn-play-avatar').title = s.aiEnabled ? '顯示或隱藏 AI 頭像（⌘⇧I）' : 'AI 助手沒有啟用';
  document.body.dataset.seq = String(s.seq);
});
