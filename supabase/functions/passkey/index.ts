// Отключено 29.12.2026: вместо отпечатка / Windows Hello — вход по лицу через камеру (supabase/functions/face).
Deno.serve(() => new Response(JSON.stringify({ error: "unknown" }), { status: 410, headers: { "content-type": "application/json", "access-control-allow-origin": "https://thermo-ai-os.vercel.app", "access-control-allow-headers": "content-type, x-te-session" } }));
