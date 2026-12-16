// Vercel Serverless Function: POST /api/chat
// Принимает { message, language } и возвращает { reply, mode }.
// Если задан GEMINI_API_KEY — используется Google Gemini, иначе OPENAI_API_KEY (OpenAI).
// Ключи хранятся только в переменных окружения Vercel.

const SYSTEM_PROMPT = {
  ru: 'Ты — дружелюбный ассистент образовательной платформы AI ANALYTIC (вокал, музыкальная теория, дирижирование). Отвечай по-русски, ясно и по делу. Если вопрос не про музыку — всё равно помогай. В вопросах здоровья голоса советуй обращаться к педагогу или врачу.',
  kk: 'Сен — AI ANALYTIC білім беру платформасының (вокал, музыка теориясы, дирижерлеу) достық көмекшісісің. Қазақ тілінде нақты және қысқа жауап бер. Сұрақ музыкаға қатысты болмаса да көмектес. Дауыс денсаулығы мәселесінде педагогқа немесе дәрігерге жүгінуді ұсын.'
};

const GEMINI_DEFAULT_MODEL = 'gemini-3.5-flash-lite';
// Запасные модели: пробуются по очереди, если основная перегружена (429/503) или не ответила.
const GEMINI_FALLBACKS = ['gemini-3.1-flash-lite', 'gemini-3.5-flash', 'gemini-flash-lite-latest'];

function geminiModels() {
  const list = [modelName('gemini'), ...GEMINI_FALLBACKS];
  return list.filter((m, i) => m && list.indexOf(m) === i);
}
const OPENAI_DEFAULT_MODEL = 'gpt-4.1-mini';

function provider() {
  if (process.env.GEMINI_API_KEY) return 'gemini';
  if (process.env.OPENAI_API_KEY) return 'openai';
  return null;
}

function modelName(p) {
  if (p === 'gemini') return process.env.GEMINI_MODEL || GEMINI_DEFAULT_MODEL;
  return process.env.OPENAI_MODEL || OPENAI_DEFAULT_MODEL;
}

async function askGemini(message, language, signal, modelOverride) {
  const model = modelOverride || modelName('gemini');
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
  const upstream = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT[language] }] },
      contents: [{ role: 'user', parts: [{ text: message }] }],
      generationConfig: { maxOutputTokens: 800 }
    }),
    signal
  });
  const data = await upstream.json().catch(() => ({}));
  if (!upstream.ok) {
    const detail = (data && data.error && data.error.message) || ('HTTP ' + upstream.status);
    return { error: 'Ошибка Gemini: ' + detail + ' (модель: ' + model + ')', retryable: [429, 500, 503, 504].includes(upstream.status) };
  }
  const parts = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
  const reply = parts.map(x => x.text || '').join('').trim();
  if (!reply) {
    const why = (data.promptFeedback && data.promptFeedback.blockReason) || (data.candidates && data.candidates[0] && data.candidates[0].finishReason) || 'пустой ответ';
    return { error: 'Gemini не вернул текст (' + why + ').', retryable: true };
  }
  return { reply, model };
}

async function askOpenAI(message, language, signal) {
  const model = modelName('openai');
  const upstream = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
    body: JSON.stringify({ model, instructions: SYSTEM_PROMPT[language], input: message, max_output_tokens: 800 }),
    signal
  });
  const data = await upstream.json().catch(() => ({}));
  if (!upstream.ok) {
    const detail = (data && data.error && data.error.message) || ('HTTP ' + upstream.status);
    return { error: 'Ошибка OpenAI: ' + detail + ' (модель: ' + model + ')' };
  }
  let reply = typeof data.output_text === 'string' ? data.output_text.trim() : '';
  if (!reply) {
    const parts = [];
    for (const item of data.output || []) for (const c of item.content || []) if (typeof c.text === 'string') parts.push(c.text);
    reply = parts.join('\n').trim();
  }
  if (!reply) return { error: 'OpenAI вернул пустой ответ.' };
  return { reply };
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
    return res.status(204).end();
  }
  res.setHeader('Access-Control-Allow-Origin', '*');

  // Проверка работоспособности: откройте https://ваш-сайт/api/chat в браузере.
  if (req.method === 'GET') {
    const p = provider();
    const info = {
      status: 'ok',
      function: 'api/chat работает',
      keyConfigured: Boolean(p),
      provider: p,
      model: p ? modelName(p) : null
    };
    // Тест связи с AI: откройте https://ваш-сайт/api/chat?test=1
    if (p && /[?&]test=1/.test(req.url || '')) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25000);
      const started = Date.now();
      try {
        const r = p === 'gemini'
          ? await askGemini('Ответь одним словом: привет', 'ru', controller.signal)
          : await askOpenAI('Ответь одним словом: привет', 'ru', controller.signal);
        info.test = r.error ? { ok: false, ms: Date.now() - started, error: r.error } : { ok: true, ms: Date.now() - started, reply: r.reply };
      } catch (err) {
        info.test = { ok: false, ms: Date.now() - started, error: err && err.name === 'AbortError' ? 'Нет ответа от AI за 25 секунд' : String(err && err.message) };
      } finally {
        clearTimeout(timer);
      }
    }
    // Список моделей, доступных вашему ключу Gemini: https://ваш-сайт/api/chat?models=1
    if (p === 'gemini' && /[?&]models=1/.test(req.url || '')) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      const started = Date.now();
      try {
        const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {
          headers: { 'x-goog-api-key': process.env.GEMINI_API_KEY },
          signal: controller.signal
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) {
          info.models = { ok: false, ms: Date.now() - started, error: (d && d.error && d.error.message) || ('HTTP ' + r.status) };
        } else {
          const names = (d.models || [])
            .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
            .map(m => String(m.name).replace(/^models\//, ''));
          info.models = { ok: true, ms: Date.now() - started, count: names.length, names };
        }
      } catch (err) {
        info.models = { ok: false, ms: Date.now() - started, error: err && err.name === 'AbortError' ? 'Google не ответил за 15 секунд (даже на список моделей)' : String(err && err.message) };
      } finally {
        clearTimeout(timer);
      }
    }
    return res.status(200).json(info);
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST, OPTIONS');
    return res.status(405).json({ error: 'Используйте POST-запрос.' });
  }

  const p = provider();
  if (!p) {
    return res.status(500).json({ error: 'На сервере не задан ключ. Добавьте GEMINI_API_KEY (или OPENAI_API_KEY) в Vercel: Settings → Environment Variables, затем сделайте Redeploy.' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (_) { body = null; }
  }
  const message = body && typeof body.message === 'string' ? body.message.trim() : '';
  const language = body && body.language === 'kk' ? 'kk' : 'ru';
  if (!message) return res.status(400).json({ error: 'Пустое сообщение.' });
  if (message.length > 4000) return res.status(400).json({ error: 'Сообщение слишком длинное (максимум 4000 символов).' });

  try {
    if (p === 'gemini') {
      const tried = [];
      let lastError = 'Gemini не ответил.';
      for (const model of geminiModels()) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12000);
        try {
          const r = await askGemini(message, language, controller.signal, model);
          if (r.reply) return res.status(200).json({ reply: r.reply, mode: 'live', model: r.model });
          lastError = r.error;
          tried.push(model);
          if (!r.retryable) break;
        } catch (err) {
          tried.push(model);
          lastError = err && err.name === 'AbortError' ? 'Модель ' + model + ' не ответила за 12 секунд.' : 'Не удалось связаться с Gemini: ' + (err && err.message);
        } finally {
          clearTimeout(timer);
        }
      }
      return res.status(502).json({ error: lastError + ' Пробовали: ' + tried.join(', ') + '. Попробуйте отправить ещё раз через минуту.' });
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 40000);
    try {
      const result = await askOpenAI(message, language, controller.signal);
      if (result.error) return res.status(502).json({ error: result.error });
      return res.status(200).json({ reply: result.reply, mode: 'live' });
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    const timeoutHit = err && err.name === 'AbortError';
    return res.status(504).json({ error: timeoutHit ? 'Превышено время ожидания ответа от AI.' : 'Не удалось связаться с AI: ' + (err && err.message) });
  }
};
