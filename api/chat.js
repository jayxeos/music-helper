// Vercel Serverless Function: POST /api/chat
// Принимает { message, language } и возвращает { reply, mode }.
// Ключ берётся только из переменной окружения OPENAI_API_KEY.

const SYSTEM_PROMPT = {
  ru: 'Ты — дружелюбный ассистент образовательной платформы AI ANALYTIC (вокал, музыкальная теория, дирижирование). Отвечай по-русски, ясно и по делу. Если вопрос не про музыку — всё равно помогай. В вопросах здоровья голоса советуй обращаться к педагогу или врачу.',
  kk: 'Сен — AI ANALYTIC білім беру платформасының (вокал, музыка теориясы, дирижерлеу) достық көмекшісісің. Қазақ тілінде нақты және қысқа жауап бер. Сұрақ музыкаға қатысты болмаса да көмектес. Дауыс денсаулығы мәселесінде педагогқа немесе дәрігерге жүгінуді ұсын.'
};

function extractText(data) {
  if (typeof data.output_text === 'string' && data.output_text.trim()) return data.output_text.trim();
  const parts = [];
  for (const item of data.output || []) {
    for (const c of item.content || []) {
      if (typeof c.text === 'string') parts.push(c.text);
    }
  }
  return parts.join('\n').trim();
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
    return res.status(200).json({
      status: 'ok',
      function: 'api/chat работает',
      keyConfigured: Boolean(process.env.OPENAI_API_KEY),
      model: process.env.OPENAI_MODEL || 'gpt-4.1-mini'
    });
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST, OPTIONS');
    return res.status(405).json({ error: 'Используйте POST-запрос.' });
  }

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'На сервере не задана переменная окружения OPENAI_API_KEY. Добавьте её в Vercel (Settings → Environment Variables) и сделайте Redeploy.' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (_) { body = null; }
  }
  const message = body && typeof body.message === 'string' ? body.message.trim() : '';
  const language = body && body.language === 'kk' ? 'kk' : 'ru';
  if (!message) return res.status(400).json({ error: 'Пустое сообщение.' });
  if (message.length > 4000) return res.status(400).json({ error: 'Сообщение слишком длинное (максимум 4000 символов).' });

  const model = process.env.OPENAI_MODEL || 'gpt-4.1-mini';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 40000);

  try {
    const upstream = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + apiKey
      },
      body: JSON.stringify({
        model,
        instructions: SYSTEM_PROMPT[language],
        input: message,
        max_output_tokens: 800
      }),
      signal: controller.signal
    });

    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      const detail = (data && data.error && data.error.message) || ('HTTP ' + upstream.status);
      return res.status(502).json({ error: 'Ошибка OpenAI: ' + detail + ' (модель: ' + model + ')' });
    }

    const reply = extractText(data);
    if (!reply) return res.status(502).json({ error: 'OpenAI вернул пустой ответ.' });
    return res.status(200).json({ reply, mode: 'live' });
  } catch (err) {
    const timeoutHit = err && err.name === 'AbortError';
    return res.status(504).json({ error: timeoutHit ? 'Превышено время ожидания ответа OpenAI.' : 'Не удалось связаться с OpenAI: ' + (err && err.message) });
  } finally {
    clearTimeout(timer);
  }
};
