const app = document.querySelector('#app');
const STORAGE_KEY = 'super-normal-judge-history-v01';

const verdicts = {
  SUPER_NORMAL: { label: 'SUPER NORMAL', color: '#12864a' },
  BORDERLINE: { label: 'BORDERLINE', color: '#d46a13' },
  NOT_SUPER_NORMAL: { label: 'NOT SUPER NORMAL', color: '#c92d2d' }
};

const factorExplanations = {
  'Original character': {
    title: '車本来の性格',
    description: 'その変更によって、車本来の特性や持ち味が大きく損なわれていないか。'
  },
  'Daily usability': {
    title: '日常での使いやすさ',
    description: 'その変更によって、日常での扱いやすさや実用性が大きく損なわれていないか。'
  },
  'Performance balance': {
    title: '性能のバランス',
    description: '性能向上だけに偏らず、車全体とのバランスが保たれているか。'
  },
  'Overall integration': {
    title: '全体との調和',
    description: '車両特性や用途、変更する意図が無理なく噛み合っているか。'
  }
};

const mockResults = [
  {
    verdict: 'SUPER_NORMAL', score: 87,
    summary: '車本来の軽快さを崩さず、日常域での操作感を整える意図が明確です。絶対性能より扱いやすさを求める、筋の通った変更です。',
    factors: [
      { label: 'Original character', score: 92 },
      { label: 'Daily usability', score: 95 },
      { label: 'Performance balance', score: 88 },
      { label: 'Overall integration', score: 88 }
    ]
  },
  {
    verdict: 'BORDERLINE', score: 64,
    summary: '狙いは理解できますが、日常での扱いやすさとの交換条件があります。用途に対して変化量が少し大きく、慎重な選択が必要です。',
    factors: [
      { label: 'Original character', score: 62 },
      { label: 'Daily usability', score: 58 },
      { label: 'Performance balance', score: 34 },
      { label: 'Overall integration', score: 72 }
    ]
  },
  {
    verdict: 'NOT_SUPER_NORMAL', score: 29,
    summary: '用途と装着意図に対して変更の影響が大きく、車本来のバランスを変えすぎる可能性があります。目的と手段をもう一度整理したい変更です。',
    factors: [
      { label: 'Original character', score: 28 },
      { label: 'Daily usability', score: 34 },
      { label: 'Performance balance', score: 9 },
      { label: 'Overall integration', score: 41 }
    ]
  }
];

let currentResult = null;
const carSvg = () => document.querySelector('#car-template').innerHTML;
const escapeHtml = (value = '') => String(value).replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]));

// Stable, predictable mock. Replace only this function when the Jev integration is specified.
export async function judgeModification(input) {
  const key = `${input.vehicle} ${input.part} ${input.intent}`.toLowerCase();
  const risky = ['爆音', '直管', '巨大', 'ドリフト', 'サーキット専用', '極端'];
  const balanced = ['純正', '日常', '応答', '扱いやす', '快適', 'パワーアップは求めていない'];
  const result = risky.some(word => key.includes(word)) ? mockResults[2]
    : balanced.some(word => key.includes(word)) ? mockResults[0]
      : mockResults[1];
  await new Promise(resolve => setTimeout(resolve, 1300));
  return structuredClone(result);
}

function setActiveNav(view) {
  document.querySelectorAll('nav button').forEach(button => {
    button.toggleAttribute('aria-current', button.dataset.nav === view);
  });
}

function navigate(view, data) {
  setActiveNav(view);
  if (view === 'input') renderInput();
  if (view === 'history') renderHistory();
  if (view === 'about') renderAbout();
  if (view === 'result' && data) renderResult(data);
  app.focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderInput() {
  app.innerHTML = `
    <section class="screen input-layout">
      <div class="intro-lockup">
        <p class="eyebrow">Modification compatibility check / v0.1</p>
        <h1>IS IT<br>SUPER<br>NORMAL?</h1>
        <p class="lead">その変更は、車本来の性格やバランスを保っているか。車、用途、パーツ、そして意図から判定します。</p>
        ${carSvg()}
      </div>
      <form id="judge-form" class="form-grid">
        <div class="field full"><label for="vehicle">車両 *</label><input id="vehicle" name="vehicle" required placeholder="スズキ スイフトスポーツ ZC33S"></div>
        <div class="field full"><label for="usage">主な用途 <span class="optional">OPTIONAL</span></label><input id="usage" name="usage" placeholder="普段乗り、ドライブ、たまにオートテスト"></div>
        <div class="field"><label for="part">付けたいパーツ *</label><input id="part" name="part" required placeholder="感度MAX"></div>
        <div class="field"><label for="url">製品URL <span class="optional">OPTIONAL / 保存のみ</span></label><input id="url" name="url" type="url" placeholder="https://example.com/product"></div>
        <div class="field full"><label for="intent">なぜ付けたい？ *</label><textarea id="intent" name="intent" required placeholder="ブリッピング時などのアクセル応答を改善したい。パワーアップは求めていない。"></textarea></div>
        <div class="form-actions"><button class="primary" type="submit">JUDGE THIS →</button></div>
      </form>
    </section>`;
  document.querySelector('#judge-form').addEventListener('submit', handleSubmit);
}

async function handleSubmit(event) {
  event.preventDefault();
  const input = Object.fromEntries(new FormData(event.currentTarget));
  renderJudging();
  const result = await judgeModification(input);
  currentResult = { id: crypto.randomUUID(), judgedAt: new Date().toISOString(), input, ...result };
  saveResult(currentResult);
  navigate('result', currentResult);
}

function renderJudging() {
  setActiveNav('');
  app.innerHTML = `<section class="screen judging"><div>
    <p class="eyebrow">Context analysis in progress</p>
    <h1>JUDGING...</h1>
    <div class="loading-line" aria-hidden="true"></div>
    ${carSvg()}
    <p class="status" role="status">車両・用途・変更意図を照合しています</p>
  </div></section>`;
}

function renderResult(result) {
  currentResult = result;
  const verdict = verdicts[result.verdict];
  const factors = result.factors.map((factor, index) => {
    const explanation = factorExplanations[factor.label];
    const tooltipId = `factor-tooltip-${index}`;
    return `<div class="factor">
      <span class="factor-label">${escapeHtml(factor.label)}${explanation ? `<button class="factor-info" type="button" aria-label="${escapeHtml(factor.label)}の説明" aria-expanded="false" aria-controls="${tooltipId}">i</button>` : ''}</span>
      <div class="track"><i style="width:${factor.score}%"></i></div><b>${factor.score}</b>
      ${explanation ? `<span class="factor-tooltip" id="${tooltipId}" role="tooltip" hidden><strong>${escapeHtml(explanation.title)}</strong><span>${escapeHtml(explanation.description)}</span></span>` : ''}
    </div>`;
  }).join('');
  app.innerHTML = `<section class="screen" style="--accent:${verdict.color}">
    <p class="eyebrow">Judgement / ${formatDate(result.judgedAt)}</p>
    <div class="result-top">
      <h1 class="result-title">${verdict.label}</h1>
      <div class="result-score">${result.score}<span>%</span></div>
    </div>
    <div class="result-details">
      <div>
        <p class="summary">${escapeHtml(result.summary)}</p>
        <p class="meta">${escapeHtml(result.input.vehicle)}<br>${escapeHtml(result.input.part)}${result.input.usage ? `<br>${escapeHtml(result.input.usage)}` : ''}</p>
      </div>
      <div>
        <p class="eyebrow">Evaluation factors</p>
        <div class="factors">${factors}</div>
        <div class="result-actions"><button class="primary" id="share-button">SHARE RESULT</button><button class="secondary" data-nav="input">JUDGE AGAIN</button></div>
      </div>
    </div>
  </section>`;
  document.querySelector('#share-button').addEventListener('click', () => openShare(result));
}

function readHistory() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) ?? []; } catch { return []; }
}

function saveResult(result) {
  const history = [result, ...readHistory()].slice(0, 50);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(history));
}

function renderHistory() {
  const history = readHistory();
  const list = history.length ? `<div class="history-list">${history.map(item => {
    const verdict = verdicts[item.verdict];
    return `<button class="history-item" data-history-id="${item.id}" style="--item-color:${verdict.color}">
      <span class="history-date">${formatDate(item.judgedAt)}</span>
      <span class="history-main"><strong>${escapeHtml(item.input.vehicle)}</strong><span>${escapeHtml(item.input.part)}</span></span>
      <span class="history-verdict">${verdict.label}<b>${item.score}%</b></span>
    </button>`;
  }).join('')}</div>` : '<p class="empty">まだ判定履歴はありません。</p>';
  app.innerHTML = `<section class="screen">
    <div class="section-head"><div><p class="eyebrow">Local archive</p><h1>HISTORY</h1></div>
    <p class="local-note">この端末にのみ保存されています。<br>アカウントやクラウド同期は使用しません。</p></div>
    ${list}
    ${history.length ? '<p style="margin-top:28px;text-align:right"><button class="danger-link" id="clear-history">履歴をすべて削除</button></p>' : ''}
  </section>`;
  document.querySelectorAll('[data-history-id]').forEach(button => button.addEventListener('click', () => {
    navigate('result', history.find(item => item.id === button.dataset.historyId));
  }));
  document.querySelector('#clear-history')?.addEventListener('click', () => {
    if (confirm('この端末に保存された判定履歴をすべて削除しますか？')) {
      localStorage.removeItem(STORAGE_KEY); renderHistory();
    }
  });
}

function renderAbout() {
  app.innerHTML = `<section class="screen about-grid">
    <div><p class="eyebrow">About the judgement</p><h1>ABOUT</h1>${carSvg()}</div>
    <div class="about-copy">
      <p class="big">SUPER NORMAL JUDGEは、その変更が車本来の性格やバランスを保っているかを判定します。</p>
      <p>パーツそのものの絶対評価ではありません。どの車に、何を、どんな用途と意図で装着するのか。その文脈から考えます。</p>
      <ul><li>日常性を大きく損なわないこと</li><li>車本来の性格を変えすぎないこと</li><li>変化や絶対性能だけを目的としないこと</li><li>用途と変更する意図に無理がないこと</li></ul>
      <p class="disclaimer">判定は絶対的な正解ではありません。<br>最後に決めるのは、あなたです。</p>
      <p>判定履歴はこのブラウザ内にのみ保存されます。アカウント登録、クラウドへの送信・同期は行いません。</p>
    </div>
  </section>`;
}

function formatDate(iso) {
  return new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)).replaceAll('/', '-');
}

async function drawShareCard(result) {
  const canvas = document.createElement('canvas');
  canvas.width = 1080; canvas.height = 1350;
  const ctx = canvas.getContext('2d');
  const verdict = verdicts[result.verdict];
  ctx.fillStyle = '#f7f7f4'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#cfcfc9'; ctx.lineWidth = 2; ctx.strokeRect(45, 45, 990, 1260);
  // Match the result screen's em-based tracking at the card's font sizes.
  ctx.letterSpacing = `${56 * -0.04}px`;
  ctx.fillStyle = '#151515'; ctx.font = '800 56px Arial'; ctx.fillText('SUPER NORMAL', 90, 130); ctx.fillText('JUDGE', 90, 130 + 56 * 0.9);
  ctx.letterSpacing = '0px';
  ctx.font = '700 31px Arial'; ctx.fillText(result.input.part.slice(0, 34), 90, 335);
  ctx.font = '400 25px Arial'; ctx.fillStyle = '#6d6d68'; ctx.fillText(result.input.vehicle.slice(0, 45), 90, 380);
  ctx.letterSpacing = `${78 * -0.07}px`;
  ctx.fillStyle = verdict.color; ctx.font = '800 78px Arial'; ctx.fillText(verdict.label, 90, 570);
  const scoreFontSize = 220;
  const percentScale = 0.65;
  ctx.fillStyle = '#151515';
  ctx.font = `800 ${scoreFontSize}px Arial`;
  ctx.letterSpacing = `${scoreFontSize * -0.09}px`;
  const scoreText = String(result.score);
  ctx.fillText(scoreText, 80, 805);
  const percentX = 80 + ctx.measureText(scoreText).width;
  ctx.font = `800 ${scoreFontSize * percentScale}px Arial`;
  ctx.letterSpacing = `${scoreFontSize * percentScale * -0.04}px`;
  ctx.fillText('%', percentX, 805);
  ctx.letterSpacing = '0px';
  const symbol = new Image();
  symbol.src = 'assets/super-normal.svg';
  await symbol.decode();
  ctx.drawImage(symbol, 225, 875, 630, 315);
  ctx.font = '400 22px Arial'; ctx.fillStyle = '#6d6d68'; ctx.fillText('by Alma Structure', 90, 1240);
  return canvas;
}

async function openShare(result) {
  const canvas = await drawShareCard(result);
  const overlay = document.createElement('div'); overlay.className = 'share-overlay';
  overlay.innerHTML = `<div class="share-dialog" role="dialog" aria-modal="true" aria-labelledby="share-title">
    <img class="share-preview" alt="判定結果シェアカードのプレビュー">
    <div class="share-copy"><p class="eyebrow">SHARE CARD</p><h2 id="share-title">SHARE YOUR<br>JUDGEMENT.</h2><p>判定結果を共有・保存できます。</p><button class="primary" id="native-share">SHARE / SAVE</button><button class="secondary" id="download-share">DOWNLOAD PNG</button><button class="danger-link" id="close-share" style="margin-top:20px;align-self:center">CLOSE</button></div>
  </div>`;
  overlay.querySelector('img').src = canvas.toDataURL('image/png');
  document.body.appendChild(overlay);
  overlay.querySelector('#close-share').addEventListener('click', () => overlay.remove());
  overlay.addEventListener('click', event => { if (event.target === overlay) overlay.remove(); });
  const download = () => { const link = document.createElement('a'); link.download = `super-normal-judge-${result.score}.png`; link.href = canvas.toDataURL('image/png'); link.click(); };
  overlay.querySelector('#download-share').addEventListener('click', download);
  overlay.querySelector('#native-share').addEventListener('click', async () => {
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    const file = new File([blob], 'super-normal-judge.png', { type: 'image/png' });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ title: 'SUPER NORMAL JUDGE', text: `${verdicts[result.verdict].label} ${result.score}%`, files: [file] }); } catch (error) { if (error.name !== 'AbortError') download(); }
    } else download();
  });
}

document.addEventListener('click', event => {
  const infoButton = event.target.closest('.factor-info');
  document.querySelectorAll('.factor-info[aria-expanded="true"]').forEach(button => {
    if (button !== infoButton) {
      button.setAttribute('aria-expanded', 'false');
      document.querySelector(`#${button.getAttribute('aria-controls')}`)?.setAttribute('hidden', '');
    }
  });
  if (infoButton) {
    const tooltip = document.querySelector(`#${infoButton.getAttribute('aria-controls')}`);
    const willOpen = infoButton.getAttribute('aria-expanded') !== 'true';
    infoButton.setAttribute('aria-expanded', String(willOpen));
    tooltip?.toggleAttribute('hidden', !willOpen);
    return;
  }
  const button = event.target.closest('[data-nav]');
  if (button) navigate(button.dataset.nav);
});

document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  document.querySelectorAll('.factor-info[aria-expanded="true"]').forEach(button => {
    button.setAttribute('aria-expanded', 'false');
    document.querySelector(`#${button.getAttribute('aria-controls')}`)?.setAttribute('hidden', '');
    button.focus();
  });
});

navigate('input');
