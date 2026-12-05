import {
  judgeModification, paymentEnabled, readActiveJudge, prepareActiveJudge, rememberJudgeId,
  clearActiveJudge, rememberCompletion, paymentRequest, loadStripe
} from './judge-api.mjs';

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

let judging = false;
function getVerdict(result) {
  if (result.source !== 'jev' && verdicts[result.verdict]) return verdicts[result.verdict];
  // Use the already-rounded displayed percentage; do not recalculate Jev scores.
  return verdicts[result.score >= 80 ? 'SUPER_NORMAL' : result.score >= 60 ? 'BORDERLINE' : 'NOT_SUPER_NORMAL'];
}

const carSvg = () => document.querySelector('#car-template').innerHTML;
const escapeHtml = (value = '') => String(value).replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]));

function setActiveNav(view) {
  document.querySelectorAll('nav button').forEach(button => {
    button.toggleAttribute('aria-current', button.dataset.nav === view);
  });
}

function focusPageStart() {
  app.focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function navigate(view, data) {
  if (judging) return;
  setActiveNav(view);
  if (view === 'input') renderInput(data);
  if (view === 'history') renderHistory();
  if (view === 'about') renderAbout();
  if (view === 'result' && data) renderResult(data);
  focusPageStart();
}

function renderInput(input = {}, error = '', status = '') {
  app.innerHTML = `
    <section class="screen input-layout">
      <div class="intro-lockup">
        <p class="eyebrow">Modification compatibility check / v0.2</p>
        <h1>IS IT<br>SUPER<br>NORMAL?</h1>
        <p class="lead">その変更は、車本来の性格やバランスを保っているか。車、用途、パーツ、そして意図から判定します。</p>
        ${carSvg()}
      </div>
      <form id="judge-form" class="form-grid">
        <div class="field full"><label for="vehicle">車両 *</label><input id="vehicle" name="vehicle" required placeholder="スズキ スイフトスポーツ ZC33S"></div>
        <div class="field full"><label for="usage">主な用途 *</label><input id="usage" name="usage" required placeholder="平日は通勤・買い物、週末はドライブ・ワインディング"></div>
        <div class="field"><label for="part">付けたいパーツ *</label><input id="part" name="part" required placeholder="感度MAX"></div>
        <div class="field"><label for="partDescription">パーツの説明 *</label><textarea id="partDescription" name="partDescription" required placeholder="発進・低速加速時のスロットル応答を改善。ペダル信号の補正ではなく、スロットルモーターの作動速度を制御するタイプ。"></textarea></div>
        <div class="field full"><label for="intent">なぜ付けたい？ *</label><textarea id="intent" name="intent" required placeholder="発進時やブリッピング時などのアクセル応答を改善したい。パワーアップは求めていない。"></textarea></div>
        <p class="form-note">入力内容は判定のためTypeSafe AIへ、入力内容と判定結果はコメント生成のためOpenAIへ送信されます。このアプリの判定履歴は、ご利用のブラウザ内に保存されます。</p>
        ${status ? `<p class="form-note" role="status">${escapeHtml(status)}</p>` : ''}
        ${error ? `<p class="form-error" role="alert" tabindex="-1">${escapeHtml(error)}</p>` : ''}
        <div class="form-actions"><button class="primary" type="submit">JUDGE THIS →</button></div>
      </form>
    </section>`;
  const form = document.querySelector('#judge-form');
  for (const name of ['vehicle', 'usage', 'part', 'partDescription', 'intent']) {
    if (typeof input[name] === 'string') form.elements.namedItem(name).value = input[name];
  }
  form.addEventListener('submit', handleSubmit);
  document.querySelector('.form-error')?.focus();
}

async function handleSubmit(event) {
  event.preventDefault();
  if (judging) return;
  const input = Object.fromEntries(new FormData(event.currentTarget));
  if (Object.values(input).some(value => !value.trim())) {
    renderInput(input, '5項目すべてを入力してください。空白のみの入力は使用できません。');
    return;
  }
  judging = true;
  try {
    if (await paymentEnabled()) {
      await startPayment(input);
      return;
    }
  } catch (error) {
    judging = false;
    renderInput(input, error.message);
    return;
  }
  document.querySelectorAll('[data-nav]').forEach(button => { button.disabled = true; });
  renderJudging();
  try {
    const result = await judgeModification(input);
    const record = { id: crypto.randomUUID(), judgedAt: new Date().toISOString(), input, ...result };
    const saved = saveResult(record);
    judging = false;
    navigate('result', { ...record, historySaveFailed: !saved });
  } catch (error) {
    setActiveNav('input');
    renderInput(input, error.message);
  } finally {
    judging = false;
    document.querySelectorAll('[data-nav]').forEach(button => { button.disabled = false; });
  }
}

function renderJudging(message = '判定・コメントを生成しています') {
  setActiveNav('');
  app.innerHTML = `<section class="screen judging"><div>
    <p class="eyebrow">Context analysis in progress</p>
    <h1>JUDGING...</h1>
    <div class="loading-line" aria-hidden="true"></div>
    ${carSvg()}
    <p class="status" role="status">${escapeHtml(message)}</p>
  </div></section>`;
}

function renderResult(result, awaitingCompletion = false, status = '') {
  const live = result.source === 'jev' || !verdicts[result.verdict];
  const verdict = getVerdict(result);
  const factors = result.factors.map((factor, index) => {
    const explanation = factorExplanations[factor.label];
    const tooltipId = `factor-tooltip-${index}`;
    return `<div class="factor"${live ? ` data-raw-score="${factor.rawScore}"` : ''}>
      <span class="factor-label">${escapeHtml(factor.label)}${explanation ? `<button class="factor-info" type="button" aria-label="${escapeHtml(factor.label)}の説明" aria-expanded="false" aria-controls="${tooltipId}">i</button>` : ''}</span>
      <div class="track"><i style="width:${factor.score}%"></i></div><b>${factor.score}</b>
      ${explanation ? `<span class="factor-tooltip" id="${tooltipId}" role="tooltip" hidden><strong>${escapeHtml(explanation.title)}</strong><span>${escapeHtml(explanation.description)}</span></span>` : ''}
    </div>`;
  }).join('');
  app.innerHTML = `<section class="screen" style="--accent:${verdict.color}">
    <p class="eyebrow">${live ? 'SUPER NORMAL度' : 'MOCK RESULT / 過去のデモ判定'} / ${formatDate(result.judgedAt)}</p>
    ${result.historySaveFailed ? '<p class="form-note" role="status">この端末に履歴を保存できませんでした。判定結果は以下で確認できます。</p>' : ''}
    ${status ? `<p class="form-note" role="status">${escapeHtml(status)}</p>` : ''}
    <div class="result-top">
      <h1 class="result-title">${verdict.label}</h1>
      <div class="result-score">${result.score}<span>%</span></div>
    </div>
    <div class="result-details">
      <div>
        ${live ? renderExplanation(result.explanation) : `<p class="summary">${escapeHtml(result.summary)}</p>`}
      </div>
      <div>
        <p class="eyebrow">Evaluation factors</p>
        <div class="factors">${factors}</div>
        <p class="meta"><strong class="meta-part">${escapeHtml(result.input.part)}</strong><br>${escapeHtml(result.input.vehicle)}${result.input.usage ? `<br>${escapeHtml(result.input.usage)}` : ''}</p>
        ${live ? '<p class="form-note">この判定は参考情報のため、部品の適合性や取付け後の安全性はメーカーや施工業者にご確認ください。</p>' : ''}
        <div class="result-actions"><button class="primary" id="share-button">SHARE RESULT</button><button class="secondary" id="judge-again"${awaitingCompletion ? ' disabled' : ''}>JUDGE AGAIN</button></div>
      </div>
    </div>
    ${awaitingCompletion ? '<div id="completion-controls"></div>' : ''}
    ${result.judge_id ? `<div class="result-judge-id form-note">
      <div><span>JUDGE ID</span> <code>${escapeHtml(result.judge_id)}</code>
        <button type="button" id="copy-judge-id" aria-label="JUDGE IDをコピー">コピー</button>
      </div>
      <p class="form-note" id="copy-judge-id-status" role="status"></p>
    </div>` : ''}
  </section>`;
  document.querySelector('#share-button')?.addEventListener('click', () => openShare(result));
  document.querySelector('#judge-again')?.addEventListener('click', () => navigate('input', result.input));
  const copyJudgeId = document.querySelector('#copy-judge-id');
  if (copyJudgeId) {
    const copyStatus = document.querySelector('#copy-judge-id-status');
    copyJudgeId.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(result.judge_id);
        copyStatus.textContent = 'JUDGE IDをコピーしました。';
      } catch {
        copyStatus.textContent = 'コピーできませんでした。表示されているJUDGE IDを選択してコピーしてください。';
      }
    });
  }
}

function renderExplanation(explanation) {
  if (!explanation) return '';
  const completed = explanation?.status === 'completed' && typeof explanation.comment === 'string';
  return `<section class="judgment-comment" aria-labelledby="comment-title">
    <h2 class="eyebrow" id="comment-title">判定コメント</h2>
    ${completed ? `<p class="comment-body">${escapeHtml(explanation.comment)}</p>` : '<p class="form-note" role="status">判定コメントを生成できませんでした。スコアと4軸の判定結果は表示しています。</p>'}
  </section>${completed && explanation.input_assessment?.has_caution === true ? `<section class="input-assessment" aria-labelledby="assessment-title">
    <h2 class="eyebrow" id="assessment-title">入力情報についての注意</h2>
    <p class="comment-body">${escapeHtml(explanation.input_assessment.note)}</p>
  </section>` : ''}`;
}

function readHistory() {
  try {
    const history = JSON.parse(localStorage.getItem(STORAGE_KEY));
    return Array.isArray(history) ? history : [];
  } catch { return []; }
}

function saveResult(result) {
  try {
    const history = readHistory();
    if (result.judge_id && history.some(item => item.judge_id === result.judge_id)) return true;
    localStorage.setItem(STORAGE_KEY, JSON.stringify([result, ...history].slice(0, 50)));
    return true;
  } catch {
    return false;
  }
}

function renderHistory() {
  const history = readHistory();
  const list = history.length ? `<div class="history-list">${history.map(item => {
    const verdict = getVerdict(item);
    return `<button class="history-item" data-history-id="${item.id}" style="--item-color:${verdict.color}">
      <span class="history-date">${formatDate(item.judgedAt)}</span>
      <span class="history-main"><strong>${escapeHtml(item.input.part)}</strong><span>${escapeHtml(item.input.vehicle)}</span></span>
      <span class="history-verdict">${verdict.label}<b>${item.score}%</b></span>
    </button>`;
  }).join('')}</div>` : '<p class="empty">まだ判定履歴はありません。</p>';
  app.innerHTML = `<section class="screen">
    <div class="section-head"><div><p class="eyebrow">Local archive</p><h1>HISTORY</h1></div>
    <p class="local-note">履歴はこのブラウザにのみ保存されます。<br>他の端末やブラウザには同期されません。</p></div>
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
      <h2 class="eyebrow">入力情報と履歴について</h2>
      <p>入力内容は判定のためTypeSafe AIへ、入力内容と判定結果はコメント生成のためOpenAIへ送信されます。</p>
      <p>このアプリの判定履歴は、ご利用のブラウザ内に保存されます。アカウント登録やクラウド同期は行いません。</p>
    </div>
  </section>`;
}

function formatDate(iso) {
  return new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)).replaceAll('/', '-');
}

function fitShareText(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = '…';
  if (ctx.measureText(ellipsis).width > maxWidth) return '';
  // Keep emoji and combining characters intact when shortening the label.
  const segments = Array.from(new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(text), item => item.segment);
  let low = 0;
  let high = segments.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const candidate = segments.slice(0, middle).join('') + ellipsis;
    if (ctx.measureText(candidate).width <= maxWidth) low = middle;
    else high = middle - 1;
  }
  return segments.slice(0, low).join('') + ellipsis;
}

async function drawShareCard(result) {
  const canvas = document.createElement('canvas');
  canvas.width = 1080; canvas.height = 1350;
  const ctx = canvas.getContext('2d');
  const verdict = getVerdict(result);
  ctx.fillStyle = '#f7f7f4'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#cfcfc9'; ctx.lineWidth = 2; ctx.strokeRect(45, 45, 990, 1260);
  // Match the result screen's em-based tracking at the card's font sizes.
  ctx.letterSpacing = `${56 * -0.04}px`;
  ctx.fillStyle = '#151515'; ctx.font = '800 56px Arial'; ctx.fillText('SUPER NORMAL', 90, 130); ctx.fillText('JUDGE', 90, 130 + 56 * 0.9);
  ctx.letterSpacing = '0px';
  ctx.font = '700 31px Arial';
  ctx.fillText(fitShareText(ctx, result.input.part, canvas.width - 90 * 2), 90, 335);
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
  const percentX = 80 + ctx.measureText(scoreText).width + 8;
  ctx.font = `800 ${scoreFontSize * percentScale}px Arial`;
  ctx.letterSpacing = '0px';
  ctx.fillText('%', percentX, 805);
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
      try { await navigator.share({ title: 'SUPER NORMAL JUDGE', text: `${getVerdict(result).label} ${result.score}%`, files: [file] }); } catch (error) { if (error.name !== 'AbortError') download(); }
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
if (typeof fetch === 'function') {
  paymentEnabled().then(enabled => {
    if (!enabled || judging || !readActiveJudge()) return;
    judging = true;
    return startPayment();
  }).catch(() => {});
}

async function startPayment(input) {
  let record;
  try {
    record = input ? await prepareActiveJudge(input) : readActiveJudge();
    if (!record) {
      judging = false;
      navigate('input');
      return;
    }
    if (record.completion_pending) {
      await confirmCompletion(record);
      return;
    }
    const initial = record.judge_id ? await paymentRequest(record, 'status') : null;
    const resumeCheckout = !initial || ['checkout_available', 'checkout_preparing', 'session_reconciliation_pending'].includes(initial.payment_state);
    const data = resumeCheckout ? await paymentRequest(record, 'create') : initial;
    if (data.judge_id) record = await rememberJudgeId(record, data.judge_id);
    await renderPayment(record, data);
  } catch (error) {
    if (!record) throw error;
    if (error.code === 'judge_unavailable') {
      renderUnconfirmed(record);
    } else {
      renderPaymentNotice(record, error.message, true);
    }
  }
}

const pollInterval = 1050;
const terminalStates = new Set(['completed', 'canceled', 'expired']);

async function finishJudge(record, status, result) {
  await clearActiveJudge(record);
  judging = false;
  const message = status === 'completed' ? 'JUDGEが完了しました。' :
    status === 'expired' ? 'このJUDGEの利用期限が切れました。' : '';
  if (result) {
    setActiveNav('result');
    renderResult(result, false, message);
  } else {
    setActiveNav('input');
    renderInput(status === 'canceled' ? record : {}, '', message);
    focusPageStart();
  }
}

function newTabLink(href, label) {
  return `<a href="${href}" target="_blank" rel="noopener" aria-label="${label}（新しいタブ）">${label}<span class="new-tab-mark" aria-hidden="true">↗</span></a>`;
}

const supportLink = newTabLink('commercial-disclosure.html#contact', 'お問い合わせ窓口');

function supportPrompt(record) {
  return `${record.judge_id ? 'JUDGE IDを添えて、' : ''}${supportLink}へご連絡ください。`;
}

function renderUnconfirmed(record, message = 'JUDGEの終了状態を確認できません。') {
  renderPaymentNotice(record, message, false, false, true);
  app.querySelector('section').insertAdjacentHTML('beforeend', `
    <p>運営者から終了済みとの案内を受けた場合は、このJUDGEを閉じられます。</p>
    <button class="secondary" id="check-judge">状態を再確認</button>
    <button class="secondary" id="close-judge">確認済みのJUDGEを閉じる</button>`);
  document.querySelector('#check-judge').addEventListener('click', event => {
    event.currentTarget.disabled = true;
    void startPayment();
  });
  document.querySelector('#close-judge').addEventListener('click', async () => {
    if (!confirm('運営者から、このJUDGEは終了済みとの案内を受けましたか？')) return;
    try {
      await finishJudge(record);
    } catch (error) {
      renderUnconfirmed(record, error.message);
    }
  });
}

function checkJudgment(record, delay = pollInterval) {
  setTimeout(async () => {
    try {
      await renderPayment(record, await paymentRequest(record, 'status'));
    } catch (error) {
      if (error.code === 'judge_unavailable') return renderUnconfirmed(record);
      renderJudging('JUDGEの状態を確認できません。通信が回復するまでお待ちください。');
      checkJudgment(record, error.retryAfter ?? 3000);
    }
  }, delay);
}

async function runJudgment(record, expectedStatus) {
  try {
    const next = await paymentRequest(record, 'run', expectedStatus);
    if (next.status === 'paid') {
      checkJudgment(record);
      return;
    }
    await renderPayment(record, next);
  } catch (error) {
    if (error.code === 'judge_unavailable') return renderUnconfirmed(record);
    renderJudging('JUDGEの開始を確認できません。現在の状態を確認します。');
    checkJudgment(record, error.retryAfter ?? pollInterval);
  }
}

async function renderJudgment(record, data) {
  if (data.status === 'paid') {
    renderJudging('100円の支払いを確認しました。判定を開始しています…');
    await runJudgment(record, 'paid');
  } else if (data.status === 'retryable') {
    app.innerHTML = `<section class="screen judgment-retry"><h1>判定を完了できませんでした</h1>
      <p>同じ入力で追加料金なしで再試行できます。</p>
      <button class="primary" id="retry-judge">RETRY JUDGE</button>
      <p class="judgment-retry-id form-note">JUDGE ID <code>${escapeHtml(record.judge_id)}</code></p>
    </section>`;
    document.querySelector('#retry-judge').addEventListener('click', () => {
      renderJudging('判定を開始しています…');
      void runJudgment(record, 'retryable');
    });
  } else if (data.result) {
    await renderPaidResult(record, data.result);
  } else {
    const commenting = data.status === 'result_ready';
    const start = commenting ? data.comment_started_at : data.processing_started_at;
    const slow = Date.now() - start * 1000 >= (commenting ? 5000 : 10000);
    const message = commenting
      ? (slow ? 'コメント生成に時間がかかっています…' : 'コメントを生成しています…')
      : (slow ? '判定に時間がかかっています…' : '判定しています…');
    const status = document.querySelector('.judging .status');
    if (!status) renderJudging(message);
    else if (status.textContent !== message) status.textContent = message;
    checkJudgment(record);
  }
}

async function confirmCompletion(record, result) {
  const controls = document.querySelector('#completion-controls');
  if (controls) controls.textContent = 'JUDGEの完了を確認しています…';
  else renderPaymentNotice(record, 'JUDGEの完了を確認しています…');
  try {
    const data = await paymentRequest(record, 'complete');
    if (!terminalStates.has(data.status)) throw new Error('JUDGEの完了を確認できませんでした。');
    await finishJudge(record, data.status, result);
  } catch (error) {
    if (error.code === 'judge_unavailable') {
      const message = 'JUDGEの完了を確認できません。';
      if (!controls) return renderUnconfirmed(record, message);
      controls.innerHTML = `<p role="status">${message} JUDGE ID <code>${escapeHtml(record.judge_id)}</code></p>
        <button class="secondary" id="completion-help">終了確認の案内</button>`;
      document.querySelector('#completion-help').addEventListener('click', () => renderUnconfirmed(record, message));
      return;
    }
    if (!controls) return renderPaymentNotice(record, error.message, true);
    controls.innerHTML = `<p role="status">${escapeHtml(error.message)}</p>
      <button class="secondary" id="retry-completion">完了を再確認</button>`;
    document.querySelector('#retry-completion').addEventListener('click', () => confirmCompletion(record, result));
  }
}

async function renderPaidResult(record, result) {
  renderResult(result, true);
  focusPageStart();
  const controls = document.querySelector('#completion-controls');

  async function complete(saveHistory = true) {
    controls.textContent = saveHistory ? 'HISTORYに保存しています…' : '完了確認を準備しています…';
    let ready;
    try {
      ready = await rememberCompletion(record, saveHistory ? () => saveResult(result) : undefined);
    } catch (error) {
      controls.innerHTML = `<p role="alert">${escapeHtml(error.message)} 完了確認の準備ができませんでした。</p>
        <button class="secondary" id="retry-completion">再試行</button>`;
      document.querySelector('#retry-completion').addEventListener('click', () => complete(saveHistory));
      return;
    }
    if (ready) return confirmCompletion(record, result);

    controls.innerHTML = `<p role="alert">この端末にHISTORYを保存できませんでした。</p>
      <p>「保存せず終了」を選ぶと、この結果はHISTORYに残らず、終了後は再表示できません。</p>
      <button class="secondary" id="retry-history">再試行</button>
      <button class="secondary" id="skip-history">保存せず終了</button>`;
    document.querySelector('#retry-history').addEventListener('click', () => complete());
    document.querySelector('#skip-history').addEventListener('click', () => complete(false));
  }

  await complete();
}

function renderPaymentNotice(record, message, retry = false, watch = false, showSupport = false) {
  app.innerHTML = `<section class="screen"><h1>JUDGEの状況</h1>
    <p role="status">${escapeHtml(message)}</p>
    ${record.judge_id ? `<p>JUDGE ID <code>${escapeHtml(record.judge_id)}</code></p>` : ''}
    ${showSupport ? `<p>${supportPrompt(record)}</p>` : ''}
    ${retry ? '<button class="secondary" id="resume-payment">JUDGEの状態を再確認</button>' : ''}
  </section>`;
  const resume = document.querySelector('#resume-payment');
  let timer;
  resume?.addEventListener('click', () => {
    clearTimeout(timer);
    resume.disabled = true;
    startPayment().catch(error => renderPaymentNotice(record, error.message, true, watch, showSupport));
  });
  if (watch && resume && record.judge_id) {
    const check = async () => {
      let delay = pollInterval;
      try {
        const next = await paymentRequest(record, 'status');
        if (!resume.isConnected || resume.disabled) return;
        if (next.status !== 'pending_payment') {
          await renderPayment(record, next);
          return;
        }
      } catch (error) {
        if (!resume.isConnected || resume.disabled) return;
        if (error.code === 'judge_unavailable') return renderUnconfirmed(record);
        delay = error.retryAfter ?? 3000;
      }
      if (resume.isConnected && !resume.disabled) timer = setTimeout(check, delay);
    };
    timer = setTimeout(check, pollInterval);
  }
}

async function renderPayment(record, data) {
  if (terminalStates.has(data.status)) return finishJudge(record, data.status);
  if (['paid', 'processing', 'retryable', 'result_ready'].includes(data.status)) {
    return renderJudgment(record, data);
  }
  if (!data.checkout) {
    const expiration = data.payment_state === 'expiration_pending';
    renderPaymentNotice(record, expiration ? '支払い操作の期限を過ぎました。支払い状況の確定をお待ちください。' :
      '決済の照合が保留されています。再決済せず、このJUDGEの状態を再確認してください。', true, true, !expiration);
    return;
  }

  app.innerHTML = `<section class="screen checkout">
    <div class="checkout-details">
      <h1>1 JUDGE</h1>
      <p class="checkout-price"><strong>100円</strong>（税込）</p>
      <p>1 JUDGEで1回分の判定を利用できます。Apple PayまたはGoogle Payでの支払いを確認すると、判定を自動で開始します。</p>
      <ul class="checkout-conditions">
        <li>判定結果が保存される前に処理が失敗した場合は、支払い確認から24時間以内に、追加料金なしで同じ入力で再試行できます。</li>
        <li>通信障害などで結果を受け取れなかった場合は、結果の保存から24時間以内に、同じブラウザで同じ結果を再表示できます。完了後は、ブラウザのHISTORYに保存した結果を開けます。</li>
        <li>AIによる補足コメントは付随機能です。判定結果が正常に保存されていれば、コメントを生成・表示できなくても判定は成立します。</li>
      </ul>
      <h2>判定内容の確認</h2>
      <dl class="checkout-input">
        <dt>車両</dt><dd>${escapeHtml(record.vehicle ?? '')}</dd>
        <dt>主な用途</dt><dd>${escapeHtml(record.usage ?? '')}</dd>
        <dt>付けたいパーツ</dt><dd>${escapeHtml(record.part ?? '')}</dd>
        <dt>パーツの説明</dt><dd>${escapeHtml(record.partDescription ?? '')}</dd>
        <dt>なぜ付けたい？</dt><dd>${escapeHtml(record.intent ?? '')}</dd>
      </dl>
      <p>JUDGEの作成から30分で支払い操作を停止します。支払い前にキャンセルでき、入力を修正する場合もキャンセル後に入力画面へ戻れます。</p>
      <h2>キャンセル・返金</h2>
      <p>支払い確定後は、判定結果の保存前も含め、利用者都合によるキャンセル・返金はお受けしていません。サービス側の事情で判定を提供できない場合は、${supportLink}へご連絡ください。</p>
    </div>
    <div class="checkout-actions">
      <nav class="checkout-legal" aria-label="法令関連">
        ${newTabLink('terms.html', '利用規約')}
        ${newTabLink('privacy.html', 'プライバシーポリシー')}
        ${newTabLink('commercial-disclosure.html', '特定商取引法に基づく表記')}
      </nav>
      <label class="checkout-consent"><input id="checkout-consent" type="checkbox" aria-describedby="checkout-consent-hint"> 利用規約に同意する</label>
      <div id="express-checkout" inert></div>
      <p class="form-note" id="checkout-consent-hint">利用規約に同意すると、支払いボタンを使えます。</p>
      <p id="payment-message" role="status">決済方法を確認しています…</p>
      <p id="wallet-feedback" role="status" hidden></p>
      <div class="checkout-buttons">
        <button class="secondary" id="cancel-payment" type="button">キャンセル</button>
        <button class="secondary" id="verify-payment" hidden>支払い状況を確認</button>
      </div>
      <p class="checkout-id">JUDGE ID <code>${escapeHtml(record.judge_id)}</code></p>
      <p id="payment-support" hidden>状態を確認できない場合は、${supportPrompt(record)}</p>
    </div>
  </section>`;
  focusPageStart();
  const container = document.querySelector('#express-checkout');
  const consent = document.querySelector('#checkout-consent');
  const message = document.querySelector('#payment-message');
  const walletFeedback = document.querySelector('#wallet-feedback');
  const cancel = document.querySelector('#cancel-payment');
  const verify = document.querySelector('#verify-payment');
  const paymentSupport = document.querySelector('#payment-support');
  const bodyStyle = document.body.style;
  const overflow = bodyStyle.getPropertyValue('overflow');
  const overflowPriority = bodyStyle.getPropertyPriority('overflow');
  let element;
  let finished = false;
  let busy = false;
  let confirming = false;
  let timer;

  const restoreScroll = () => {
    // Stripe can leave the page locked before its confirm event or during teardown.
    if (bodyStyle.getPropertyValue('overflow') === 'hidden' && overflow !== 'hidden') {
      if (overflow) bodyStyle.setProperty('overflow', overflow, overflowPriority);
      else bodyStyle.removeProperty('overflow');
    }
  };
  const closeCheckout = () => {
    finished = true;
    clearTimeout(timer);
    try {
      element?.destroy();
    } finally {
      restoreScroll();
    }
  };
  const finish = async next => {
    if (finished) return;
    closeCheckout();
    await renderPayment(record, next);
  };
  const schedulePoll = (delay = pollInterval) => {
    if (!finished) timer = setTimeout(poll, delay);
  };
  const poll = async () => {
    if (finished) return;
    try {
      const next = await paymentRequest(record, 'status');
      if (finished) return;
      // Stripe may still be closing its authentication dialog when Webhook marks the JUDGE paid.
      if (confirming) {
        schedulePoll();
        return;
      }
      if (next.status !== 'pending_payment' || next.payment_state !== 'checkout_available') {
        await finish(next);
        return;
      }
      schedulePoll();
    } catch (error) {
      if (finished) return;
      if (!confirming && error.code === 'judge_unavailable') {
        closeCheckout();
        renderUnconfirmed(record);
        return;
      }
      message.textContent = '決済状況を確認できません。通信が回復するまでお待ちください。';
      schedulePoll(error.retryAfter ?? 3000);
    }
  };
  const setBusy = value => {
    busy = value;
    cancel.disabled = value;
    consent.disabled = value;
  };
  const syncConsent = () => {
    if (finished || busy) return;
    container.inert = !consent.checked;
  };
  consent.addEventListener('change', syncConsent);
  syncConsent();

  cancel.addEventListener('click', async () => {
    if (busy || finished) return;
    setBusy(true);
    container.hidden = true;
    try {
      await finish(await paymentRequest(record, 'cancel'));
    } catch (error) {
      if (!finished) {
        message.textContent = error.message;
        verify.hidden = false;
        paymentSupport.hidden = false;
      } else {
        renderPaymentNotice(record, error.message, true);
      }
    }
  });
  const verifyPayment = async () => {
    if (finished || verify.disabled) return;
    verify.disabled = true;
    message.textContent = 'Stripeで支払い状況を確認しています…';
    try {
      const next = await paymentRequest(record, 'payment/verify');
      if (finished) return;
      if ((next.status && next.status !== 'pending_payment') || next.payment_state === 'expiration_pending') {
        await finish(next);
      } else if (next.payment_confirmation === 'unpaid') {
        verify.hidden = true;
        paymentSupport.hidden = true;
        container.hidden = false;
        message.textContent = '未決済を確認しました。支払いまたはキャンセルを選択できます。';
        setBusy(false);
        syncConsent();
      }
    } catch {
      // Keep the same JUDGE locked until Stripe confirms the outcome.
    } finally {
      if (!finished && busy) {
        message.textContent = '支払い状況が未確定です。再決済せず、支払い状況を確認してください。';
        verify.hidden = false;
        paymentSupport.hidden = false;
      }
      verify.disabled = false;
    }
  };
  verify.addEventListener('click', verifyPayment);
  schedulePoll();

  try {
    const Stripe = await loadStripe();
    if (finished) return;
    const checkout = Stripe(data.checkout.publishable_key).initCheckoutElementsSdk({
      clientSecret: data.checkout.client_secret
    });
    const loaded = await checkout.loadActions();
    if (finished) return;
    if (loaded.type !== 'success') throw new Error();
    element = checkout.createExpressCheckoutElement({
      layout: { maxColumns: 2, maxRows: 0, overflow: 'never' },
      paymentMethods: {
        applePay: 'always',
        googlePay: 'always',
        link: 'never',
        paypal: 'never',
        amazonPay: 'never',
        klarna: 'never'
      }
    });
    element.on('ready', ({ availablePaymentMethods }) => {
      message.textContent = availablePaymentMethods?.applePay || availablePaymentMethods?.googlePay ? '' :
        'この環境ではApple PayまたはGoogle Payを利用できないため、購入できません。';
    });
    element.on('loaderror', () => {
      if (!finished && !busy) message.textContent = '決済画面を読み込めませんでした。';
    });
    element.on('cancel', () => {
      if (finished || busy || !walletFeedback.hidden) return;
      walletFeedback.textContent = '支払いの承認を受け取る前にウォレットが閉じました。';
      walletFeedback.hidden = false;
    });
    element.on('confirm', async event => {
      if (finished || busy || !consent.checked || !['apple_pay', 'google_pay'].includes(event.expressPaymentType)) {
        event.paymentFailed({ reason: 'fail' });
        return;
      }
      setBusy(true);
      confirming = true;
      walletFeedback.hidden = true;
      let failure = '';
      try {
        const result = await loaded.actions.confirm({
          expressCheckoutConfirmEvent: event,
          redirect: 'if_required',
          returnUrl: new URL('/', window.location.origin).href
        });
        if (result.type === 'error') {
          const code = result.error?.code;
          failure = typeof code === 'string' && /^[a-z0-9_]{1,64}$/.test(code) ? code : 'confirmation_error';
        }
      } catch (error) {
        const detail = typeof error?.message === 'string' ? error.message : '';
        if (/return[_ ]?url/i.test(detail)) failure = 'return_url_error';
        else if (/e-?mail/i.test(detail)) failure = 'email_error';
        else if (/billing address/i.test(detail)) failure = 'billing_address_error';
        else if (/unhandled|confirm event/i.test(detail)) failure = 'confirm_event_error';
        else failure = error?.name === 'IntegrationError' ? 'stripe_integration_error' : 'confirmation_interrupted';
      } finally {
        restoreScroll();
        confirming = false;
      }
      if (finished) return;
      if (failure) {
        walletFeedback.textContent = `ウォレットの決済確定でエラーが発生しました（${failure}）。`;
        walletFeedback.hidden = false;
      }
      container.hidden = true;
      await verifyPayment();
    });
    element.mount(container);
  } catch {
    if (!finished) message.textContent = '決済画面を読み込めませんでした。キャンセルするか、ページを再読み込みしてください。';
  }
}
