// PDF 匯入的渲染端（docs/15）：主程序給 PDF 的位元組，這裡逐頁畫成 PNG、取出每段文字的位置與字級，一頁一頁交回去。
import * as pdfjs from '../../../node_modules/pdfjs-dist/build/pdf.mjs';

const lib = (p) => new URL(`../../../node_modules/pdfjs-dist/${p}`, import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = lib('build/pdf.worker.mjs');

async function run() {
  const job = await window.pdfImport.job();
  const doc = await pdfjs.getDocument({ data: job.data, cMapUrl: lib('cmaps/'), cMapPacked: true, standardFontDataUrl: lib('standard_fonts/') }).promise;
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const base = page.getViewport({ scale: 1 });
    // 畫到舞台大小（1280×720）的 job.density 倍，投影時放大也清楚
    const scale = Math.min(job.stage.width / base.width, job.stage.height / base.height) * job.density;
    const vp = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    const ctx = canvas.getContext('2d');
    await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise;
    const tc = await page.getTextContent();
    const items = tc.items.filter((it) => typeof it.str === 'string' && it.str.trim()).map((it) => {
      const tx = pdfjs.Util.transform(vp.transform, it.transform);
      const size = Math.hypot(tx[2], tx[3]);
      return { str: it.str, x: tx[4], y: tx[5] - size, w: it.width * scale, size };
    });
    await window.pdfImport.page({ index: i, count: doc.numPages, png: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height, items });
    page.cleanup();
  }
  await window.pdfImport.done({ count: doc.numPages });
}
run().catch((e) => window.pdfImport.fail(String(e?.message ?? e)));
