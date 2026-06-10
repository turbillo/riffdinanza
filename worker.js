export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/estado')                               return handleEstado(env);
    if (path === '/participar' && request.method === 'POST') return handleParticipar(env, request);
    if (path === '/admin')                                return handleAdmin(env, request);
    if (path === '/contact' && request.method === 'POST') return handleContact(env, request);

    return env.ASSETS.fetch(request);
  },
};

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'no-store',
};

// ── Estado público del concurso ───────────────────────────────────────────────

async function handleEstado(env) {
  const [stateRaw, pastRaw] = await Promise.all([
    env.DATA.get('contest:state'),
    env.DATA.get('contest:past_winners'),
  ]);

  const state = stateRaw ? JSON.parse(stateRaw) : defaultState();
  const pastWinners = pastRaw ? JSON.parse(pastRaw) : [];

  // Oculta la respuesta correcta mientras el concurso esté activo
  const response = { ...state, pastWinners };
  if (state.status !== 'revealed') {
    delete response.song;
  }

  return new Response(JSON.stringify(response), { headers: JSON_HEADERS });
}

// ── Participar ────────────────────────────────────────────────────────────────

async function handleParticipar(env, request) {
  const stateRaw = await env.DATA.get('contest:state');
  const state = stateRaw ? JSON.parse(stateRaw) : defaultState();

  if (state.status !== 'active') {
    return new Response(JSON.stringify({ error: 'El concurso no está activo en este momento.' }), {
      status: 400, headers: JSON_HEADERS,
    });
  }

  let body;
  try { body = await request.json(); } catch {
    return new Response(JSON.stringify({ error: 'Datos inválidos.' }), { status: 400, headers: JSON_HEADERS });
  }

  const name      = String(body.name      || '').trim().slice(0, 60);
  const instagram = String(body.instagram || '').trim().replace(/^@/, '').slice(0, 40);
  const guess     = String(body.guess     || '').trim().slice(0, 200);

  if (!name || !instagram || !guess) {
    return new Response(JSON.stringify({ error: 'Nombre, Instagram y respuesta son obligatorios.' }), {
      status: 400, headers: JSON_HEADERS,
    });
  }

  // Generar código único
  const code = 'RD-' + Math.random().toString(36).slice(2, 7).toUpperCase();
  const timestamp = new Date().toISOString();

  // Guardar participación
  await env.DATA.put(`participant:${code}`, JSON.stringify({ name, instagram, guess, timestamp, code }));

  // Incrementar contador
  const count = parseInt(await env.DATA.get('participants:count') || '0') + 1;
  await env.DATA.put('participants:count', String(count));

  return new Response(JSON.stringify({ ok: true, code, count }), { headers: JSON_HEADERS });
}

// ── Panel de administración ───────────────────────────────────────────────────

async function handleAdmin(env, request) {
  if (request.method === 'GET') {
    return new Response(adminHTML(), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }

  if (request.method === 'POST') {
    let body;
    try { body = await request.json(); } catch {
      return new Response(JSON.stringify({ error: 'JSON inválido' }), { status: 400, headers: JSON_HEADERS });
    }

    if (body.password !== env.ADMIN_PASSWORD) {
      return new Response(JSON.stringify({ error: 'Contraseña incorrecta' }), { status: 401, headers: JSON_HEADERS });
    }

    const action = body.action;

    if (action === 'set_contest') {
      const state = {
        status:   body.status   || 'active',
        videoUrl: body.videoUrl || '',
        clue:     body.clue     || '',
        endDate:  body.endDate  || '',
        winner:   body.winner   || null,
        song:     body.song     || '',
        edition:  body.edition  || '',
      };
      await env.DATA.put('contest:state', JSON.stringify(state));
      return new Response(JSON.stringify({ ok: true, state }), { headers: JSON_HEADERS });
    }

    if (action === 'get_participants') {
      const { keys } = await env.DATA.list({ prefix: 'participant:' });
      const participants = await Promise.all(
        keys.map(({ name }) => env.DATA.get(name).then(v => JSON.parse(v || 'null')))
      );
      const count = parseInt(await env.DATA.get('participants:count') || '0');
      return new Response(JSON.stringify({ participants: participants.filter(Boolean), count }), { headers: JSON_HEADERS });
    }

    if (action === 'add_past_winner') {
      const pastRaw = await env.DATA.get('contest:past_winners');
      const past = pastRaw ? JSON.parse(pastRaw) : [];
      past.unshift(body.winner);
      await env.DATA.put('contest:past_winners', JSON.stringify(past.slice(0, 20)));
      return new Response(JSON.stringify({ ok: true }), { headers: JSON_HEADERS });
    }

    if (action === 'reset_participants') {
      const { keys } = await env.DATA.list({ prefix: 'participant:' });
      await Promise.all(keys.map(({ name }) => env.DATA.delete(name)));
      await env.DATA.put('participants:count', '0');
      return new Response(JSON.stringify({ ok: true }), { headers: JSON_HEADERS });
    }

    return new Response(JSON.stringify({ error: 'Acción desconocida' }), { status: 400, headers: JSON_HEADERS });
  }

  return new Response('Method not allowed', { status: 405 });
}

// ── Contacto (formulario web) ─────────────────────────────────────────────────

async function handleContact(env, request) {
  let body;
  try { body = await request.json(); } catch {
    return new Response(JSON.stringify({ error: 'Bad request' }), { status: 400, headers: JSON_HEADERS });
  }

  const name    = String(body.name    || '').trim().slice(0, 100);
  const message = String(body.message || '').trim().slice(0, 2000);

  if (!name || !message) {
    return new Response(JSON.stringify({ error: 'Nombre y mensaje son obligatorios.' }), {
      status: 400, headers: JSON_HEADERS,
    });
  }

  const { EmailMessage } = await import('cloudflare:email');
  const from = 'contacto@juntassisepuede.com';
  const to   = env.CONTACT_EMAIL;

  const rawEmail = [
    'MIME-Version: 1.0',
    `From: Riff Dinanza <${from}>`,
    `To: ${to}`,
    `Subject: Mensaje desde riffdinanza.juntassisepuede.com - ${name}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    `Nombre: ${name}`,
    '',
    message,
    '',
    '---',
    'Enviado desde riffdinanza.juntassisepuede.com',
  ].join('\r\n');

  try {
    await env.EMAIL.send(new EmailMessage(from, to, rawEmail));
    return new Response(JSON.stringify({ ok: true }), { headers: JSON_HEADERS });
  } catch (err) {
    return new Response(JSON.stringify({ error: 'Error al enviar.', detail: err?.message }), {
      status: 500, headers: JSON_HEADERS,
    });
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function defaultState() {
  return { status: 'inactive', videoUrl: '', clue: '', endDate: '', winner: null, song: '', edition: '' };
}

function adminHTML() {
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Riff Dinanza — Admin</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:system-ui,sans-serif;background:#111;color:#eee;padding:24px;max-width:700px;margin:0 auto}
  h1{color:#e63946;margin-bottom:24px}
  h2{color:#aaa;font-size:14px;text-transform:uppercase;letter-spacing:1px;margin:28px 0 12px}
  input,textarea,select{width:100%;padding:8px 12px;background:#222;border:1px solid #444;color:#eee;border-radius:6px;font-size:14px;margin-bottom:10px}
  input:focus,textarea:focus{outline:none;border-color:#e63946}
  button{padding:10px 20px;background:#e63946;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:14px;font-weight:600;margin-right:8px}
  button.sec{background:#333}
  button:hover{opacity:.85}
  .msg{margin-top:12px;padding:10px;border-radius:6px;font-size:13px;display:none}
  .msg.ok{background:#1a3a1a;color:#6fcf6f}
  .msg.err{background:#3a1a1a;color:#cf6f6f}
  table{width:100%;border-collapse:collapse;font-size:13px;margin-top:12px}
  th{background:#222;padding:8px;text-align:left;color:#aaa}
  td{padding:8px;border-bottom:1px solid #222}
  label{font-size:12px;color:#aaa;display:block;margin-bottom:4px}
  .grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
</style>
</head>
<body>
<h1>🎸 Riff Dinanza — Admin</h1>

<div id="login-section">
  <h2>Contraseña</h2>
  <input type="password" id="pwd" placeholder="Contraseña de administración"/>
  <button onclick="login()">Entrar</button>
  <div class="msg" id="login-msg"></div>
</div>

<div id="main" style="display:none">

  <h2>Estado del concurso</h2>
  <div class="grid">
    <div>
      <label>Estado</label>
      <select id="status">
        <option value="inactive">Inactivo (próximamente)</option>
        <option value="active">Activo (aceptando respuestas)</option>
        <option value="closed">Cerrado (pendiente sorteo)</option>
        <option value="revealed">Revelado (ganador anunciado)</option>
      </select>
    </div>
    <div>
      <label>Edición (ej: "Riff #1")</label>
      <input type="text" id="edition" placeholder="Riff #1"/>
    </div>
  </div>
  <label>URL del vídeo de YouTube</label>
  <input type="text" id="videoUrl" placeholder="https://www.youtube.com/watch?v=..."/>
  <label>Fecha de cierre (ISO: 2026-06-10T20:00:00)</label>
  <input type="text" id="endDate" placeholder="2026-06-10T20:00:00"/>
  <label>Pista (aparece a las 24h)</label>
  <input type="text" id="clue" placeholder="Pista para los participantes..."/>
  <label>Canción correcta (solo visible al revelar)</label>
  <input type="text" id="song" placeholder="Artista - Canción"/>

  <h2>Ganador</h2>
  <div class="grid">
    <div>
      <label>Nombre</label>
      <input type="text" id="w-name" placeholder="Nombre del ganador"/>
    </div>
    <div>
      <label>Instagram</label>
      <input type="text" id="w-instagram" placeholder="@usuario"/>
    </div>
  </div>

  <button onclick="saveContest()">Guardar configuración</button>
  <button class="sec" onclick="addPastWinner()">Archivar ganador actual</button>
  <div class="msg" id="contest-msg"></div>

  <h2>Participaciones</h2>
  <button onclick="loadParticipants()">Cargar participaciones</button>
  <button class="sec" onclick="resetParticipants()">Borrar todas</button>
  <div id="participants-table"></div>
  <div class="msg" id="part-msg"></div>

</div>

<script>
let pwd = '';

function showMsg(id, text, ok) {
  const el = document.getElementById(id);
  el.textContent = text;
  el.className = 'msg ' + (ok ? 'ok' : 'err');
  el.style.display = 'block';
  setTimeout(() => el.style.display = 'none', 4000);
}

async function api(action, extra = {}) {
  const res = await fetch('/admin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: pwd, action, ...extra }),
  });
  return res.json();
}

async function login() {
  pwd = document.getElementById('pwd').value;
  const data = await api('get_participants');
  if (data.error) { showMsg('login-msg', data.error, false); return; }
  document.getElementById('login-section').style.display = 'none';
  document.getElementById('main').style.display = 'block';
  loadState();
  renderParticipants(data.participants);
}

async function loadState() {
  const res = await fetch('/estado');
  const d = await res.json();
  document.getElementById('status').value   = d.status || 'inactive';
  document.getElementById('videoUrl').value = d.videoUrl || '';
  document.getElementById('endDate').value  = d.endDate || '';
  document.getElementById('clue').value     = d.clue || '';
  document.getElementById('song').value     = d.song || '';
  document.getElementById('edition').value  = d.edition || '';
  if (d.winner) {
    document.getElementById('w-name').value      = d.winner.name || '';
    document.getElementById('w-instagram').value = d.winner.instagram || '';
  }
}

async function saveContest() {
  const winner = document.getElementById('w-name').value.trim()
    ? { name: document.getElementById('w-name').value.trim(), instagram: document.getElementById('w-instagram').value.trim() }
    : null;
  const data = await api('set_contest', {
    status:   document.getElementById('status').value,
    videoUrl: document.getElementById('videoUrl').value.trim(),
    endDate:  document.getElementById('endDate').value.trim(),
    clue:     document.getElementById('clue').value.trim(),
    song:     document.getElementById('song').value.trim(),
    edition:  document.getElementById('edition').value.trim(),
    winner,
  });
  showMsg('contest-msg', data.error || 'Configuración guardada.', !data.error);
}

async function addPastWinner() {
  const winner = {
    name:      document.getElementById('w-name').value.trim(),
    instagram: document.getElementById('w-instagram').value.trim(),
    song:      document.getElementById('song').value.trim(),
    edition:   document.getElementById('edition').value.trim(),
    date:      new Date().toLocaleDateString('es-ES'),
  };
  if (!winner.name) { showMsg('contest-msg', 'Rellena el nombre del ganador primero.', false); return; }
  const data = await api('add_past_winner', { winner });
  showMsg('contest-msg', data.error || 'Ganador archivado en el Hall of Fame.', !data.error);
}

async function loadParticipants() {
  const data = await api('get_participants');
  if (data.error) { showMsg('part-msg', data.error, false); return; }
  renderParticipants(data.participants);
}

function renderParticipants(list) {
  if (!list || list.length === 0) {
    document.getElementById('participants-table').innerHTML = '<p style="color:#666;margin-top:12px">Sin participaciones aún.</p>';
    return;
  }
  const rows = list.map(p => \`<tr>
    <td>\${p.code}</td>
    <td>\${p.name}</td>
    <td>@\${p.instagram}</td>
    <td>\${p.guess}</td>
    <td style="color:#666">\${new Date(p.timestamp).toLocaleString('es-ES')}</td>
  </tr>\`).join('');
  document.getElementById('participants-table').innerHTML = \`
    <table><thead><tr><th>Código</th><th>Nombre</th><th>Instagram</th><th>Respuesta</th><th>Fecha</th></tr></thead>
    <tbody>\${rows}</tbody></table>\`;
}

async function resetParticipants() {
  if (!confirm('¿Borrar TODAS las participaciones? Esto no se puede deshacer.')) return;
  const data = await api('reset_participants');
  showMsg('part-msg', data.error || 'Participaciones borradas.', !data.error);
  document.getElementById('participants-table').innerHTML = '';
}

document.getElementById('pwd').addEventListener('keydown', e => { if (e.key === 'Enter') login(); });
</script>
</body>
</html>`;
}
