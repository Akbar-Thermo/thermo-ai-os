// Голос для Telegram-бота: распознавание голосовых (речь → текст) и ответ голосом (текст → речь, узбекский голос).
// Azure Speech (AZURE_SPEECH_KEY + AZURE_SPEECH_REGION): узбекский распознаёт (uz-UZ) и говорит голосами
// Madina (женский) / Sardor (мужской); бесплатный уровень F0 — 5 часов распознавания и 0,5 млн символов речи в месяц.
// Без Azure распознавание может идти через Groq (GROQ_API_KEY, Whisper) — но ответить голосом тогда нельзя.
// ElevenLabs (ELEVENLABS_API_KEY) — если ключ есть, он главный: распознавание Scribe (узбекский и русский, язык сам)
// и ответ голосом (модель Eleven v4 / v3 — говорит по-узбекски). Голоса: «Madina» → женский, «Sardor» → мужской;
// свои голоса из кабинета ElevenLabs — ELEVENLABS_VOICE_F / ELEVENLABS_VOICE_M (voice_id), модель — ELEVENLABS_MODEL.
export const VOICES = { "uz-UZ-MadinaNeural": "ru-RU-SvetlanaNeural", "uz-UZ-SardorNeural": "ru-RU-DmitryNeural" };
export const DEF_VOICE = "uz-UZ-MadinaNeural";
// приблизительная цена (для лимита в программе), $: час распознавания / 1 млн символов речи
export const SPEECH_PRICE = { azureStt: 1, groqStt: 0.111, tts: 15, elevenStt: 0.4, elevenTts: 200 };
// голоса ElevenLabs по умолчанию (стандартные, есть в любом аккаунте; говорят на всех языках модели)
export const ELEVEN_VOICES = { female: "EXAVITQu4vr4xnSDxMaL", male: "JBFqnCBsd6RMkjVDRZzb" };
const ELEVEN_API = "https://api.elevenlabs.io/v1/";
const xml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

// текст для озвучки: без смайликов, ссылок, служебных знаков; «$» — «dollar»
export function speakable(t, ru = false) {
  const D = ru ? " долларов" : " dollar";
  return String(t || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, " ")
    .replace(/(\d[\d\s  .,]*?)\s*\$/g, "$1" + D).replace(/\$\s*(\d[\d\s  .,]*\d|\d)/g, "$1" + D)
    .replace(/[•·*_#`|>]+/g, " ")
    .replace(/[ \t  ]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
}
// русский текст (кириллица без узбекских букв) — читается русским голосом той же пары
export const isRussian = (t) => /[а-яё]/i.test(t) && !/[ўқғҳ]/i.test(t) && (String(t).match(/[а-яё]/gi) || []).length > (String(t).match(/[a-z]/gi) || []).length;

export function makeVoice({ azureKey = "", azureRegion = "", groqKey = "", elevenKey = "", elevenModel = "", elevenVoiceF = "", elevenVoiceM = "", fetchImpl = globalThis.fetch } = {}) {
  azureKey = String(azureKey || "").trim(); azureRegion = String(azureRegion || "").trim().toLowerCase(); groqKey = String(groqKey || "").trim();
  elevenKey = String(elevenKey || "").replace(/\s+/g, "").replace(/^["'`]+|["'`]+$/g, "");
  const azure = !!(azureKey && /^[a-z0-9]+$/.test(azureRegion)), eleven = !!elevenKey;
  if (!azure && !groqKey && !eleven) return null;
  const elErr = async (r, what) => { const j = await r.json().catch(() => null); const d = j && j.detail; const e = new Error(what + " " + r.status + (d ? ": " + (typeof d === "string" ? d : d.message || d.status || JSON.stringify(d)).slice(0, 200) : "")); e.status = r.status; return e; };
  // ElevenLabs Scribe: речь → текст (язык определяет сам — узбекский или русский)
  async function elTranscribe(bytes, name, mime, sec) {
    const fd = new FormData();
    fd.append("model_id", "scribe_v2");
    fd.append("file", new Blob([bytes], { type: mime }), name);
    fd.append("tag_audio_events", "false");
    fd.append("timestamps_granularity", "none");
    let r = await fetchImpl(ELEVEN_API + "speech-to-text", { method: "POST", headers: { "xi-api-key": elevenKey }, body: fd });
    if (r.status === 400 || r.status === 422) { // старая модель, если scribe_v2 недоступна на тарифе
      const fd1 = new FormData();
      fd1.append("model_id", "scribe_v1"); fd1.append("file", new Blob([bytes], { type: mime }), name); fd1.append("tag_audio_events", "false");
      r = await fetchImpl(ELEVEN_API + "speech-to-text", { method: "POST", headers: { "xi-api-key": elevenKey }, body: fd1 });
    }
    if (!r.ok) throw await elErr(r, "STT");
    const j = await r.json().catch(() => null);
    const text = String((j && j.text) || "").replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
    const ws = (j && j.words) || [], last = ws.length ? Number(ws[ws.length - 1].end) || 0 : 0;
    const s = sec || last;
    return { text, sec: s, cost: (Math.max(s, 1) / 3600) * SPEECH_PRICE.elevenStt };
  }
  // ElevenLabs: текст → голосовое. Сначала OGG/OPUS (голосовое в Telegram), если вдруг не OGG — MP3 (Telegram тоже принимает)
  async function elSpeak(text, voice) {
    const ru = isRussian(text);
    const t = speakable(text, ru).slice(0, 1500);
    if (!t) return null;
    const vid = voice === "uz-UZ-SardorNeural" ? (String(elevenVoiceM || "").trim() || ELEVEN_VOICES.male) : (String(elevenVoiceF || "").trim() || ELEVEN_VOICES.female);
    const models = [...new Set([String(elevenModel || "").trim(), "eleven_v4", "eleven_v3"].filter(Boolean))];
    const go = async (fmt) => {
      let last = null;
      for (const model_id of models) {
        for (const lang of [ru ? "ru" : "uz", null]) {
          const body = { text: t, model_id };
          if (lang) body.language_code = lang;
          const r = await fetchImpl(ELEVEN_API + "text-to-speech/" + encodeURIComponent(vid) + "?output_format=" + fmt, { method: "POST", headers: { "xi-api-key": elevenKey, "Content-Type": "application/json", Accept: "audio/*" }, body: JSON.stringify(body) });
          if (r.ok) return new Uint8Array(await r.arrayBuffer());
          last = await elErr(r, "TTS");
          if (r.status !== 400 && r.status !== 404 && r.status !== 422) throw last; // ключ, лимит, сеть — другие модели не помогут
        }
      }
      throw last || new Error("TTS");
    };
    let bytes = await go("opus_48000_64"), mime = "audio/ogg", name = "javob.ogg";
    const ogg = bytes.length > 4 && bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53; // «OggS»
    if (!ogg) { bytes = await go("mp3_44100_64"); mime = "audio/mpeg"; name = "javob.mp3"; }
    return { bytes, mime, name, chars: t.length, cost: (t.length / 1e6) * SPEECH_PRICE.elevenTts };
  }
  // речь → текст. bytes — файл голосового (OGG/OPUS из Telegram)
  async function transcribe(bytes, { name = "voice.ogg", mime = "audio/ogg", sec = 0 } = {}) {
    if (eleven) {
      try { return await elTranscribe(bytes, name, mime, sec); }
      catch (e) { if (!azure && !groqKey) throw e; console.error("eleven stt:", e && e.message); } // запасной — Azure / Groq
    }
    if (azure) {
      const url = "https://" + azureRegion + ".api.cognitive.microsoft.com/speechtotext/transcriptions:transcribe?api-version=2024-11-15";
      const go = async (locales) => {
        const fd = new FormData();
        fd.append("audio", new Blob([bytes], { type: mime }), name);
        fd.append("definition", JSON.stringify({ locales }));
        const r = await fetchImpl(url, { method: "POST", headers: { "Ocp-Apim-Subscription-Key": azureKey }, body: fd });
        const j = await r.json().catch(() => null);
        if (!r.ok) { const e = new Error("STT " + r.status + (j && j.error && j.error.message ? ": " + j.error.message : "")); e.status = r.status; throw e; }
        return j;
      };
      let j;
      // узбекский или русский — сервис сам определяет язык; если так нельзя — только узбекский
      try { j = await go(["uz-UZ", "ru-RU"]); } catch (e) { if (e.status !== 400 && e.status !== 422) throw e; j = await go(["uz-UZ"]); }
      const text = ((j && j.combinedPhrases) || []).map((p) => p.text).join(" ").trim();
      const s = j && j.durationMilliseconds ? j.durationMilliseconds / 1000 : sec;
      return { text, sec: s, cost: (s / 3600) * SPEECH_PRICE.azureStt };
    }
    const fd = new FormData();
    fd.append("file", new Blob([bytes], { type: mime }), name);
    fd.append("model", "whisper-large-v3");
    fd.append("response_format", "json");
    fd.append("prompt", "Thermo Engineering: obyekt, kassa, qarz, postavshik, so'm, dollar, to'lov, sklad, smeta. Объект, касса, долг, поставщик.");
    const r = await fetchImpl("https://api.groq.com/openai/v1/audio/transcriptions", { method: "POST", headers: { Authorization: "Bearer " + groqKey }, body: fd });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error("STT " + r.status + (j && j.error && j.error.message ? ": " + j.error.message : ""));
    return { text: String((j && j.text) || "").trim(), sec, cost: (Math.max(sec, 10) / 3600) * SPEECH_PRICE.groqStt };
  }
  // текст → голосовое (OGG/OPUS — Telegram показывает как голосовое сообщение)
  async function speak(text, voice = DEF_VOICE) {
    if (eleven) {
      try { return await elSpeak(text, voice); }
      catch (e) { if (!azure) throw e; console.error("eleven tts:", e && e.message); } // запасной — Azure
    }
    if (!azure) return null;
    const ru = isRussian(text);
    const t = speakable(text, ru).slice(0, 1500);
    if (!t) return null;
    const uz = VOICES[voice] ? voice : DEF_VOICE;
    const v = ru ? VOICES[uz] : uz, lang = v.slice(0, 5);
    const ssml = "<speak version='1.0' xml:lang='" + lang + "'><voice name='" + v + "'>" + xml(t) + "</voice></speak>";
    const r = await fetchImpl("https://" + azureRegion + ".tts.speech.microsoft.com/cognitiveservices/v1", {
      method: "POST",
      headers: { "Ocp-Apim-Subscription-Key": azureKey, "Content-Type": "application/ssml+xml", "X-Microsoft-OutputFormat": "ogg-48khz-16bit-mono-opus", "User-Agent": "thermo-bot" },
      body: ssml,
    });
    if (!r.ok) throw new Error("TTS " + r.status);
    return { bytes: new Uint8Array(await r.arrayBuffer()), chars: t.length, cost: (t.length / 1e6) * SPEECH_PRICE.tts };
  }
  return { stt: true, tts: azure || eleven, provider: eleven ? "elevenlabs" : azure ? "azure" : "groq", transcribe, speak };
}
