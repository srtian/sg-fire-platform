// Privacy mask + end-to-end encrypted GitHub Gist sync + device pairing
// Classic script (no modules/build step): top-level declarations are shared across js/*.js in load order.

// ==================== 10. PRIVACY MASK & E2EE GITHUB GIST SYNC ====================
const VAULT_FILE_NAME = 'sg-fire-vault.enc.json';
const VAULT_KDF_ITERATIONS = 250000;
const PRIVACY_MASK_KEY = 'sg_fire_v70_privacy_mask_v1';
const SYNC_CFG_KEY = 'sg_fire_v70_sync_cfg_v1';
const SYNC_TOKEN_KEY = 'sg_fire_v70_sync_token_v1';
const SYNC_PASS_KEY = 'sg_fire_v70_sync_pass_v1';

let privacyMasked = false;
let appInitialized = false;
let isApplyingRemoteVault = false;
let autoPushTimer = null;
let syncInFlight = false;
let syncConfig = {
  gistId: '',
  rememberToken: true,
  rememberPass: false,
  autoPush: true,
  autoPull: true,
  lastSyncAt: '',
  lastRemoteUpdatedAt: '',
  dirty: false,
  lastError: '',
  status: 'idle'
};

function getSafeStorage(kind) {
  try {
    if (typeof window !== 'undefined' && window[kind]) return window[kind];
    if (typeof globalThis !== 'undefined' && globalThis[kind]) return globalThis[kind];
  } catch (e) {}
  return null;
}

function getStoredToken() {
  const ls = getSafeStorage('localStorage');
  const ss = getSafeStorage('sessionStorage');
  try {
    return (ls && ls.getItem(SYNC_TOKEN_KEY)) || (ss && ss.getItem(SYNC_TOKEN_KEY)) || '';
  } catch (e) { return ''; }
}

function setStoredToken(token, remember) {
  const ls = getSafeStorage('localStorage');
  const ss = getSafeStorage('sessionStorage');
  const clean = String(token || '').trim();
  try {
    if (!clean) {
      if (ls) ls.removeItem(SYNC_TOKEN_KEY);
      if (ss) ss.removeItem(SYNC_TOKEN_KEY);
    } else if (remember) {
      if (ls) ls.setItem(SYNC_TOKEN_KEY, clean);
      if (ss) ss.removeItem(SYNC_TOKEN_KEY);
    } else {
      if (ss) ss.setItem(SYNC_TOKEN_KEY, clean);
      if (ls) ls.removeItem(SYNC_TOKEN_KEY);
    }
  } catch (e) {}
}

function getStoredPassphrase() {
  const ls = getSafeStorage('localStorage');
  const ss = getSafeStorage('sessionStorage');
  try {
    return (ss && ss.getItem(SYNC_PASS_KEY)) || (ls && ls.getItem(SYNC_PASS_KEY)) || '';
  } catch (e) { return ''; }
}

function setStoredPassphrase(pass, remember) {
  const ls = getSafeStorage('localStorage');
  const ss = getSafeStorage('sessionStorage');
  const val = String(pass || '');
  try {
    if (!val) {
      if (ls) ls.removeItem(SYNC_PASS_KEY);
      if (ss) ss.removeItem(SYNC_PASS_KEY);
    } else if (remember) {
      if (ls) ls.setItem(SYNC_PASS_KEY, val);
      if (ss) ss.removeItem(SYNC_PASS_KEY);
    } else {
      if (ss) ss.setItem(SYNC_PASS_KEY, val);
      if (ls) ls.removeItem(SYNC_PASS_KEY);
    }
  } catch (e) {}
}

function getEffectivePassphrase() {
  if (typeof document !== 'undefined') {
    const el = document.getElementById('syncPassphraseInput');
    if (el && el.value) return el.value;
  }
  return getStoredPassphrase();
}

function loadSyncStateFromStorage() {
  const ls = getSafeStorage('localStorage');
  try {
    const raw = ls && ls.getItem(SYNC_CFG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        syncConfig = Object.assign({}, syncConfig, parsed);
      }
    }
  } catch (e) {}
  return syncConfig;
}

function saveSyncConfigToStorage() {
  const ls = getSafeStorage('localStorage');
  try {
    if (ls) ls.setItem(SYNC_CFG_KEY, JSON.stringify(syncConfig));
  } catch (e) {}
}

function loadPrivacyMask() {
  const ls = getSafeStorage('localStorage');
  try {
    privacyMasked = Boolean(ls && ls.getItem(PRIVACY_MASK_KEY) === '1');
  } catch (e) { privacyMasked = false; }
  applyPrivacyMask(privacyMasked);
}

function applyPrivacyMask(enabled) {
  privacyMasked = Boolean(enabled);
  if (typeof document === 'undefined') return;
  document.querySelectorAll('[data-sensitive="true"]').forEach(el => {
    el.classList.toggle('privacy-masked', privacyMasked);
  });
  const btn = document.getElementById('privacyMaskBtn');
  const label = document.getElementById('privacyMaskLabel');
  const iconWrap = document.getElementById('privacyMaskIconWrap');
  if (btn) {
    btn.setAttribute('aria-pressed', privacyMasked ? 'true' : 'false');
    btn.className = privacyMasked
      ? 'inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 rounded-xl border border-slate-900 bg-slate-900 text-white hover:bg-slate-800 text-xs font-semibold transition shrink-0'
      : 'inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 text-xs font-semibold transition shrink-0';
  }
  if (label) label.textContent = privacyMasked ? '已隐藏' : '隐私';
  if (iconWrap) {
    iconWrap.innerHTML = `<i data-lucide="${privacyMasked ? 'eye-off' : 'eye'}" class="w-4 h-4"></i>`;
    if (typeof window !== 'undefined' && window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  }
}

function togglePrivacyMask(forceState) {
  const next = forceState !== undefined ? Boolean(forceState) : !privacyMasked;
  applyPrivacyMask(next);
  const ls = getSafeStorage('localStorage');
  try {
    if (ls) ls.setItem(PRIVACY_MASK_KEY, next ? '1' : '0');
  } catch (e) {}
  if (typeof showToast === 'function') {
    showToast(next ? '已开启隐私遮罩，屏幕金额已模糊隐藏' : '已解除隐私遮罩');
  }
}

function uint8ToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const parts = [];
  for (let i = 0; i < arr.length; i += 0x4000) {
    const sub = arr.subarray(i, i + 0x4000);
    let s = '';
    for (let j = 0; j < sub.length; j++) s += String.fromCharCode(sub[j]);
    parts.push(s);
  }
  return btoa(parts.join(''));
}

function base64ToUint8(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function getSubtleCryptoApi() {
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : (typeof window !== 'undefined' ? window.crypto : null);
  if (!c || !c.subtle) {
    throw new Error('当前浏览器环境不支持 Web Crypto AES-256 加密（请使用 HTTPS 或 localhost 访问）');
  }
  return c;
}

async function deriveAesKey(passphrase, salt, iterations = VAULT_KDF_ITERATIONS) {
  const cryptoApi = getSubtleCryptoApi();
  const enc = new TextEncoder();
  const baseKey = await cryptoApi.subtle.importKey(
    'raw',
    enc.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return cryptoApi.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function encryptVaultPayload(payload, passphrase) {
  if (!passphrase || String(passphrase).length < 6) {
    throw new Error('请先输入至少 6 位端到端加密主密码');
  }
  const cryptoApi = getSubtleCryptoApi();
  const salt = cryptoApi.getRandomValues(new Uint8Array(16));
  const iv = cryptoApi.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(String(passphrase), salt, VAULT_KDF_ITERATIONS);
  const plainBytes = new TextEncoder().encode(JSON.stringify(payload));
  const cipherBuf = await cryptoApi.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plainBytes
  );
  return {
    format: 'sg-fire-e2ee-vault',
    version: 1,
    alg: 'AES-256-GCM',
    kdf: 'PBKDF2-SHA256',
    iter: VAULT_KDF_ITERATIONS,
    salt: uint8ToBase64(salt),
    iv: uint8ToBase64(iv),
    ciphertext: uint8ToBase64(new Uint8Array(cipherBuf)),
    updatedAt: payload.updatedAt || new Date().toISOString()
  };
}

async function decryptEnvelopeRaw(envelope, passphrase) {
  if (!envelope || !envelope.salt || !envelope.iv || !envelope.ciphertext) throw new Error('无效的密文格式');
  if (!passphrase) throw new Error('请输入主密码以解密');
  const cryptoApi = getSubtleCryptoApi();
  let plainBuf;
  try {
    const key = await deriveAesKey(String(passphrase), base64ToUint8(envelope.salt), Number(envelope.iter) || VAULT_KDF_ITERATIONS);
    plainBuf = await cryptoApi.subtle.decrypt({ name: 'AES-GCM', iv: base64ToUint8(envelope.iv) }, key, base64ToUint8(envelope.ciphertext));
  } catch (err) {
    throw new Error('解密失败：主密码错误或密文已损坏');
  }
  return JSON.parse(new TextDecoder().decode(plainBuf));
}

async function decryptVaultEnvelope(envelope, passphrase) {
  if (!envelope || envelope.format !== 'sg-fire-e2ee-vault' || !envelope.salt || !envelope.iv || !envelope.ciphertext) {
    throw new Error('无效的加密保险库格式（缺少 sg-fire-e2ee-vault 密文字段）');
  }
  if (!passphrase) {
    throw new Error('请输入主密码以解密密文数据');
  }
  const cryptoApi = getSubtleCryptoApi();
  const salt = base64ToUint8(envelope.salt);
  const iv = base64ToUint8(envelope.iv);
  const cipherBytes = base64ToUint8(envelope.ciphertext);
  const iter = Number(envelope.iter) || VAULT_KDF_ITERATIONS;
  let plainBuf;
  try {
    const key = await deriveAesKey(String(passphrase), salt, iter);
    plainBuf = await cryptoApi.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      cipherBytes
    );
  } catch (err) {
    throw new Error('解密失败：主密码错误或密文已损坏');
  }
  try {
    const jsonText = new TextDecoder().decode(plainBuf);
    const parsed = JSON.parse(jsonText);
    if (!parsed || !Array.isArray(parsed.monthlyLogs) || parsed.monthlyLogs.length === 0) {
      throw new Error('解密后缺少有效的 monthlyLogs 数据');
    }
    return parsed;
  } catch (err) {
    throw new Error('解密失败或数据损坏：' + (err && err.message ? err.message : 'JSON 解析失败'));
  }
}

function buildVaultPayload() {
  return {
    schema: 'sg-fire-v70-vault',
    version: 1,
    updatedAt: new Date().toISOString(),
    currentG5Target,
    monthlyLogs: monthlyLogs.map(normalizeLogItem),
    checkedState: Object.assign({}, checkedState),
    myPlan: typeof getMyPlan === 'function' ? Object.assign({}, getMyPlan()) : undefined,
    holdings: typeof getHoldings === 'function' ? (getHoldings() || undefined) : undefined,
    journal: (() => {
      if (typeof getJournal === 'function') return getJournal();
      try {
        const ls = getSafeStorage('localStorage');
        const raw = ls ? ls.getItem('sg_fire_journal_v1') : null;
        if (!raw) return undefined;
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : undefined;
      } catch (e) { return undefined; }
    })(),
    macroManual: typeof getMacroOverrides === 'function' ? getMacroOverrides() : undefined,
    satellite: typeof getSatelliteState === 'function' ? getSatelliteState() : undefined,
    satelliteV3: typeof getSatelliteV3State === 'function' ? getSatelliteV3State() : undefined,
    coreFactor: typeof getCoreFactorState === 'function' ? getCoreFactorState() : undefined
  };
}

function applyVaultPayload(payload, { markDirty = false } = {}) {
  isApplyingRemoteVault = true;
  try {
    if (payload && Array.isArray(payload.monthlyLogs) && payload.monthlyLogs.length > 0) {
      monthlyLogs = payload.monthlyLogs.map(normalizeLogItem);
      const ls = getSafeStorage('localStorage');
      try { if (ls) ls.setItem(LOG_STORAGE_KEY, JSON.stringify(monthlyLogs)); } catch (e) {}
    }
    if (payload && payload.checkedState && typeof payload.checkedState === 'object') {
      checkedState = Object.assign({}, payload.checkedState);
      const ls = getSafeStorage('localStorage');
      try { if (ls) ls.setItem(CHECK_STORAGE_KEY, JSON.stringify(checkedState)); } catch (e) {}
    }
    if (payload && [1710000, 1900000, 2090000, 2330000].includes(Number(payload.currentG5Target))) {
      currentG5Target = Number(payload.currentG5Target);
      const ls = getSafeStorage('localStorage');
      try { if (ls) ls.setItem(G5_TARGET_KEY, String(currentG5Target)); } catch (e) {}
    }
    if (payload && payload.myPlan && typeof setMyPlan === 'function') {
      setMyPlan(payload.myPlan, { markDirty: false });
    }
    if (payload && payload.holdings && typeof setHoldings === 'function') {
      setHoldings(payload.holdings, { markDirty: false });
    }
    if (payload && payload.macroManual && typeof setMacroOverrides === 'function') {
      setMacroOverrides(payload.macroManual, { markDirty: false });
    }
    if (payload && Array.isArray(payload.journal)) {
      if (typeof setJournal === 'function') {
        setJournal(payload.journal, { markDirty: false });
      } else {
        const ls = getSafeStorage('localStorage');
        try { if (ls) ls.setItem('sg_fire_journal_v1', JSON.stringify(payload.journal)); } catch (e) {}
      }
    }
    if (payload && payload.satellite && typeof setSatelliteState === 'function') {
      setSatelliteState(payload.satellite, { markDirty: false });
    }
    if (payload && payload.satelliteV3 && typeof setSatelliteV3State === 'function') {
      setSatelliteV3State(payload.satelliteV3, { markDirty: false });
    }
    if (payload && payload.coreFactor && typeof setCoreFactorState === 'function') {
      setCoreFactorState(payload.coreFactor, { markDirty: false });
    }
    if (typeof syncG5ButtonsUI === 'function') syncG5ButtonsUI();
    if (typeof renderMonthlyDashboard === 'function') renderMonthlyDashboard();
    if (typeof renderChecklist === 'function') renderChecklist();
  } finally {
    isApplyingRemoteVault = false;
  }
  if (markDirty) markLocalVaultDirty();
}

async function githubGistRequest(path, method, token, body) {
  const headers = {
    'Accept': 'application/vnd.github+json',
    'Authorization': `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28'
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(`https://api.github.com${path}`, {
      method,
      cache: 'no-store',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
  } catch (err) {
    throw new Error('无法连接 GitHub API（网络异常或离线），数据已安全保存在本地浏览器');
  }
  if (!res.ok) {
    let msg = '';
    try {
      const data = await res.json();
      if (data && data.message) msg = data.message;
    } catch (e) {}
    if (res.status === 401) {
      throw new Error('GitHub Token 无效或已过期（401），请重新生成含 gist 权限的 Classic Token');
    }
    if (res.status === 403) {
      const rem = res.headers && typeof res.headers.get === 'function' ? res.headers.get('x-ratelimit-remaining') : null;
      if (rem === '0') {
        throw new Error('GitHub API 请求达到频率上限（403），请稍后再试');
      }
      throw new Error('GitHub Token 权限不足（403）：请确认使用的是 Classic Token 且已勾选 gist 作用域');
    }
    if (res.status === 404) {
      throw new Error('找不到对应的私有 Gist（404）：请检查 Gist ID 是否正确，或清空 Gist ID 重新推送新建');
    }
    throw new Error(`GitHub API 请求失败（HTTP ${res.status}）${msg ? '：' + msg : ''}`);
  }
  return res.json();
}

async function pushVaultToGist({ force = false, silent = false, tokenOverride, gistIdOverride, passphraseOverride } = {}) {
  if (syncInFlight) {
    if (silent) return { skipped: true };
    throw new Error('正在同步中，请稍候...');
  }
  const token = String(tokenOverride !== undefined ? tokenOverride : getStoredToken()).trim();
  const gistId = String(gistIdOverride !== undefined ? gistIdOverride : (syncConfig.gistId || '')).trim();
  const passphrase = String(passphraseOverride !== undefined ? passphraseOverride : getStoredPassphrase());

  if (!token) throw new Error('请先填写含 gist 权限的 GitHub Classic Token');
  if (!passphrase || passphrase.length < 6) throw new Error('请先输入至少 6 位端到端加密主密码');

  syncInFlight = true;
  syncConfig.status = 'syncing';
  syncConfig.lastError = '';
  updateSyncStatusUI();

  try {
    if (gistId && !force) {
      const remote = await githubGistRequest(`/gists/${encodeURIComponent(gistId)}`, 'GET', token);
      const remoteHasVault = Boolean(remote && remote.files && remote.files[VAULT_FILE_NAME]);
      const remoteMs = remote && remote.updated_at ? Date.parse(remote.updated_at) : 0;
      const localRemoteMs = syncConfig.lastRemoteUpdatedAt ? Date.parse(syncConfig.lastRemoteUpdatedAt) : 0;
      if (remoteHasVault && (!syncConfig.lastRemoteUpdatedAt || remoteMs > localRemoteMs)) {
        syncConfig.status = 'conflict';
        syncConfig.lastError = '检测到云端版本更新，已拦截覆盖';
        saveSyncConfigToStorage();
        updateSyncStatusUI();
        showSyncConflictBox(remote.updated_at);
        const err = new Error('检测到云端存在更新的加密版本（或该 Gist 尚未被本机拉取），已拦截覆盖。请选择先拉取云端或强制覆盖。');
        err.isConflict = true;
        throw err;
      }
    }

    const payload = buildVaultPayload();
    const envelope = await encryptVaultPayload(payload, passphrase);
    const content = JSON.stringify(envelope, null, 2);

    let result;
    if (!gistId) {
      result = await githubGistRequest('/gists', 'POST', token, {
        description: 'SG FIRE v7.0 Encrypted Vault (AES-256-GCM)',
        public: false,
        files: { [VAULT_FILE_NAME]: { content } }
      });
      syncConfig.gistId = result.id;
      if (typeof document !== 'undefined') {
        const gistInp = document.getElementById('syncGistIdInput');
        if (gistInp) gistInp.value = result.id;
      }
    } else {
      result = await githubGistRequest(`/gists/${encodeURIComponent(gistId)}`, 'PATCH', token, {
        description: 'SG FIRE v7.0 Encrypted Vault (AES-256-GCM)',
        files: { [VAULT_FILE_NAME]: { content } }
      });
    }

    syncConfig.lastRemoteUpdatedAt = result.updated_at || new Date().toISOString();
    syncConfig.lastSyncAt = new Date().toISOString();
    syncConfig.dirty = false;
    syncConfig.status = 'synced';
    syncConfig.lastError = '';
    saveSyncConfigToStorage();
    hideSyncConflictBox();
    updateSyncStatusUI();
    return { gistId: syncConfig.gistId, updatedAt: syncConfig.lastRemoteUpdatedAt, created: !gistId };
  } catch (err) {
    if (!err || !err.isConflict) {
      syncConfig.status = 'error';
      syncConfig.lastError = err && err.message ? err.message : '推送失败';
      saveSyncConfigToStorage();
      updateSyncStatusUI();
    }
    throw err;
  } finally {
    syncInFlight = false;
    updateSyncStatusUI();
  }
}

async function pullVaultFromGist({ silent = false, onlyIfNewer = false, tokenOverride, gistIdOverride, passphraseOverride } = {}) {
  if (syncInFlight) {
    if (silent) return { skipped: true };
    throw new Error('正在同步中，请稍候...');
  }
  const token = String(tokenOverride !== undefined ? tokenOverride : getStoredToken()).trim();
  const gistId = String(gistIdOverride !== undefined ? gistIdOverride : (syncConfig.gistId || '')).trim();
  const passphrase = String(passphraseOverride !== undefined ? passphraseOverride : getStoredPassphrase());

  if (!token) throw new Error('请先填写含 gist 权限的 GitHub Classic Token');
  if (!gistId) throw new Error('请先填写 32 位私有 Gist ID（首次使用请留空并点「加密推送到云端」新建）');
  if (!passphrase) throw new Error('请先输入端到端加密主密码以解密云端数据');

  syncInFlight = true;
  syncConfig.status = 'syncing';
  syncConfig.lastError = '';
  updateSyncStatusUI();

  try {
    const remote = await githubGistRequest(`/gists/${encodeURIComponent(gistId)}`, 'GET', token);
    if (onlyIfNewer && syncConfig.lastRemoteUpdatedAt && remote && remote.updated_at) {
      const remoteMs = Date.parse(remote.updated_at);
      const localRemoteMs = Date.parse(syncConfig.lastRemoteUpdatedAt);
      if (remoteMs && localRemoteMs && remoteMs <= localRemoteMs) {
        syncConfig.lastSyncAt = new Date().toISOString();
        syncConfig.status = 'synced';
        syncConfig.lastError = '';
        saveSyncConfigToStorage();
        updateSyncStatusUI();
        return { skipped: true, updatedAt: remote.updated_at };
      }
    }

    const vaultFile = remote && remote.files && remote.files[VAULT_FILE_NAME];
    if (!vaultFile) {
      throw new Error(`该 Gist 中未找到加密文件 ${VAULT_FILE_NAME}，请核对 Gist ID`);
    }

    let rawText = vaultFile.content || '';
    if ((vaultFile.truncated || !rawText) && vaultFile.raw_url) {
      let rawRes;
      try {
        rawRes = await fetch(vaultFile.raw_url, { cache: 'no-store' });
      } catch (e) {
        throw new Error('拉取完整加密文件失败（网络异常）');
      }
      if (!rawRes.ok) {
        throw new Error(`拉取完整加密文件失败（HTTP ${rawRes.status}）`);
      }
      rawText = await rawRes.text();
    }

    let envelope;
    try {
      envelope = JSON.parse(rawText);
    } catch (e) {
      throw new Error('云端文件内容不是有效的 JSON 密文');
    }

    const payload = await decryptVaultEnvelope(envelope, passphrase);
    applyVaultPayload(payload, { markDirty: false });

    syncConfig.gistId = gistId;
    syncConfig.lastRemoteUpdatedAt = (remote && remote.updated_at) || envelope.updatedAt || new Date().toISOString();
    syncConfig.lastSyncAt = new Date().toISOString();
    syncConfig.dirty = false;
    syncConfig.status = 'synced';
    syncConfig.lastError = '';
    saveSyncConfigToStorage();
    hideSyncConflictBox();
    updateSyncStatusUI();
    return { gistId, count: payload.monthlyLogs.length, updatedAt: syncConfig.lastRemoteUpdatedAt };
  } catch (err) {
    syncConfig.status = 'error';
    syncConfig.lastError = err && err.message ? err.message : '拉取失败';
    saveSyncConfigToStorage();
    updateSyncStatusUI();
    throw err;
  } finally {
    syncInFlight = false;
    updateSyncStatusUI();
  }
}

function markLocalVaultDirty() {
  if (!appInitialized || isApplyingRemoteVault) return;
  syncConfig.dirty = true;
  saveSyncConfigToStorage();
  updateSyncStatusUI();

  if (syncConfig.autoPush && getStoredToken() && syncConfig.gistId && getStoredPassphrase()) {
    clearTimeout(autoPushTimer);
    autoPushTimer = setTimeout(async () => {
      try {
        await pushVaultToGist({ silent: true });
      } catch (err) {
        if (typeof showToast === 'function' && err && err.message) {
          showToast(err.isConflict ? '云端有新版本：请点顶栏「同步冲突」处理' : `自动同步提示：${err.message}`);
        }
      }
    }, 1200);
  }
}

async function maybeAutoPullOnLoad() {
  const token = getStoredToken();
  const pass = getStoredPassphrase();
  if (!syncConfig.autoPull || !token || !syncConfig.gistId || !pass || syncConfig.dirty) return;
  try {
    const res = await pullVaultFromGist({ silent: true, onlyIfNewer: true });
    if (res && !res.skipped && typeof showToast === 'function') {
      showToast(`已从私有 Gist 自动解密同步最新数据（${res.count} 条月度记录）`);
    }
  } catch (err) {
    if (typeof showToast === 'function' && err && err.message) {
      showToast(`自动拉取提示：${err.message}`);
    }
  }
}

function updateSyncStatusUI() {
  if (typeof document === 'undefined') return;
  const dot = document.getElementById('syncStatusDot');
  const label = document.getElementById('syncStatusLabel');
  const badge = document.getElementById('syncModalStatusBadge');
  const timeEl = document.getElementById('syncModalLastTime');
  const gistLink = document.getElementById('syncModalGistLink');
  const copyBtn = document.getElementById('copyGistIdBtn');
  const monthlyBadge = document.getElementById('monthlySyncBadge');

  const hasToken = Boolean(getStoredToken());
  const hasGist = Boolean(syncConfig.gistId);
  const hasPass = Boolean(getStoredPassphrase());

  let dotCls = 'w-2 h-2 rounded-full bg-slate-300 shrink-0';
  let labelTxt = '云同步';
  let badgeCls = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-200 text-slate-700';
  let badgeTxt = '未连接 · 仅本机保存';

  if (syncInFlight || syncConfig.status === 'syncing') {
    dotCls = 'w-2 h-2 rounded-full bg-amber-500 sync-pulse shrink-0';
    labelTxt = '同步中...';
    badgeCls = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800';
    badgeTxt = '正在加解密并连接 GitHub...';
  } else if (syncConfig.status === 'conflict') {
    dotCls = 'w-2 h-2 rounded-full bg-rose-500 shrink-0';
    labelTxt = '同步冲突';
    badgeCls = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-700';
    badgeTxt = '版本冲突 · 等待选择覆盖方向';
  } else if (syncConfig.status === 'error') {
    dotCls = 'w-2 h-2 rounded-full bg-rose-500 shrink-0';
    labelTxt = '同步异常';
    badgeCls = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-700';
    badgeTxt = '同步异常（本机数据已保留）';
  } else if (hasToken && hasGist && !hasPass) {
    dotCls = 'w-2 h-2 rounded-full bg-amber-500 shrink-0';
    labelTxt = '需解锁';
    badgeCls = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800';
    badgeTxt = '已连接 Gist · 请输入主密码解锁';
  } else if (hasToken && hasGist && syncConfig.dirty) {
    dotCls = 'w-2 h-2 rounded-full bg-amber-500 shrink-0';
    labelTxt = '待同步';
    badgeCls = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800';
    badgeTxt = '本地有未推送改动';
  } else if (hasToken && hasGist) {
    dotCls = 'w-2 h-2 rounded-full bg-emerald-500 shrink-0';
    labelTxt = '已加密同步';
    badgeCls = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800';
    badgeTxt = '已连接 · AES-256 端到端加密';
  } else if (hasToken) {
    dotCls = 'w-2 h-2 rounded-full bg-amber-500 shrink-0';
    labelTxt = '待推送';
    badgeCls = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800';
    badgeTxt = '已配 Token · 点推送即自动建 Gist';
  }

  if (dot) dot.className = dotCls;
  if (label) label.textContent = labelTxt;
  if (badge) {
    badge.className = badgeCls;
    badge.textContent = badgeTxt;
  }
  if (timeEl) {
    if (syncConfig.lastSyncAt) {
      const d = new Date(syncConfig.lastSyncAt);
      const pad = n => String(n).padStart(2, '0');
      const fmt = Number.isNaN(d.getTime())
        ? syncConfig.lastSyncAt
        : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
      timeEl.textContent = `上次同步：${fmt}`;
    } else {
      timeEl.textContent = '尚未云端同步';
    }
  }
  if (gistLink && copyBtn) {
    if (hasGist) {
      gistLink.href = `https://gist.github.com/${encodeURIComponent(syncConfig.gistId)}`;
      gistLink.classList.remove('hidden');
      copyBtn.classList.remove('hidden');
    } else {
      gistLink.classList.add('hidden');
      copyBtn.classList.add('hidden');
    }
  }
  if (monthlyBadge) {
    monthlyBadge.textContent = hasToken && hasGist ? '本地 + Gist 加密同步' : '自动本地保存';
  }
}

function showSyncConflictBox(remoteUpdatedAt) {
  if (typeof document === 'undefined') return;
  const box = document.getElementById('syncConflictBox');
  const msg = document.getElementById('syncConflictMsg');
  if (msg) {
    msg.textContent = `云端更新于 ${remoteUpdatedAt || '未知时间'}，比当前本机记录（${syncConfig.lastRemoteUpdatedAt || '本机尚未拉取过该 Gist'}）更新。为防误覆盖，已拦截本次推送。`;
  }
  if (box) box.classList.remove('hidden');
}

function hideSyncConflictBox() {
  if (typeof document === 'undefined') return;
  const box = document.getElementById('syncConflictBox');
  if (box) box.classList.add('hidden');
}

function setSyncModalMessage(msg, type = 'info') {
  if (typeof document === 'undefined') return;
  const el = document.getElementById('syncModalMessage');
  if (!el) return;
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  const clsMap = {
    success: 'rounded-xl px-3.5 py-2.5 text-xs font-medium leading-relaxed bg-emerald-50 text-emerald-800 border border-emerald-200',
    error: 'rounded-xl px-3.5 py-2.5 text-xs font-medium leading-relaxed bg-rose-50 text-rose-800 border border-rose-200',
    info: 'rounded-xl px-3.5 py-2.5 text-xs font-medium leading-relaxed bg-amber-50 text-amber-900 border border-amber-200'
  };
  el.className = clsMap[type] || clsMap.info;
  el.textContent = msg;
  el.classList.remove('hidden');
}

function populateSyncModalFields() {
  if (typeof document === 'undefined') return;
  const tokenInp = document.getElementById('syncTokenInput');
  const gistInp = document.getElementById('syncGistIdInput');
  const passInp = document.getElementById('syncPassphraseInput');
  const remTok = document.getElementById('syncRememberToken');
  const remPass = document.getElementById('syncRememberPass');
  const autoPush = document.getElementById('syncAutoPush');
  const autoPull = document.getElementById('syncAutoPull');
  if (tokenInp) tokenInp.value = getStoredToken();
  if (gistInp) gistInp.value = syncConfig.gistId || '';
  if (passInp) passInp.value = getStoredPassphrase();
  if (remTok) remTok.checked = Boolean(syncConfig.rememberToken);
  if (remPass) remPass.checked = Boolean(syncConfig.rememberPass);
  if (autoPush) autoPush.checked = Boolean(syncConfig.autoPush);
  if (autoPull) autoPull.checked = Boolean(syncConfig.autoPull);
  if (syncConfig.status === 'conflict') showSyncConflictBox(syncConfig.lastRemoteUpdatedAt);
  else hideSyncConflictBox();
}

function commitSyncModalFormToStorage() {
  const token = document.getElementById('syncTokenInput').value.trim();
  const gistId = document.getElementById('syncGistIdInput').value.trim();
  const passphrase = document.getElementById('syncPassphraseInput').value;
  const rememberToken = document.getElementById('syncRememberToken').checked;
  const rememberPass = document.getElementById('syncRememberPass').checked;
  const autoPush = document.getElementById('syncAutoPush').checked;
  const autoPull = document.getElementById('syncAutoPull').checked;

  if (gistId !== syncConfig.gistId) {
    syncConfig.lastRemoteUpdatedAt = '';
    if (syncConfig.status === 'conflict') syncConfig.status = 'idle';
  }
  syncConfig.gistId = gistId;
  syncConfig.rememberToken = rememberToken;
  syncConfig.rememberPass = rememberPass;
  syncConfig.autoPush = autoPush;
  syncConfig.autoPull = autoPull;

  setStoredToken(token, rememberToken);
  setStoredPassphrase(passphrase, rememberPass);
  saveSyncConfigToStorage();
  updateSyncStatusUI();
  return { token, gistId, passphrase };
}

function openSyncModal() {
  const modal = document.getElementById('syncModal');
  if (!modal) return;
  populateSyncModalFields();
  updateSyncStatusUI();
  setSyncModalMessage('');
  modal.classList.remove('hidden');
  modal.classList.add('flex');
  modal.setAttribute('aria-hidden', 'false');
}

function closeSyncModal() {
  const modal = document.getElementById('syncModal');
  if (!modal) return;
  modal.classList.add('hidden');
  modal.classList.remove('flex');
  modal.setAttribute('aria-hidden', 'true');
}

function wireSyncModalHandlers() {
  const openBtn = document.getElementById('openSyncModalBtn');
  const closeBtn = document.getElementById('closeSyncModalBtn');
  const modal = document.getElementById('syncModal');
  if (openBtn) openBtn.addEventListener('click', openSyncModal);
  if (closeBtn) closeBtn.addEventListener('click', closeSyncModal);
  if (modal) {
    modal.addEventListener('click', e => {
      if (e.target === modal) closeSyncModal();
    });
  }
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && modal && !modal.classList.contains('hidden')) {
      closeSyncModal();
    }
  });

  const toggleVis = (inputId, btnId) => {
    const inp = document.getElementById(inputId);
    const btn = document.getElementById(btnId);
    if (!inp || !btn) return;
    btn.addEventListener('click', () => {
      const isPwd = inp.type === 'password';
      inp.type = isPwd ? 'text' : 'password';
      btn.textContent = isPwd ? '隐藏' : '显示';
    });
  };
  toggleVis('syncTokenInput', 'toggleTokenVisBtn');
  toggleVis('syncPassphraseInput', 'togglePassVisBtn');

  document.getElementById('copyGistIdBtn').addEventListener('click', () => {
    const gid = syncConfig.gistId || document.getElementById('syncGistIdInput').value.trim();
    if (!gid) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(gid).then(() => setSyncModalMessage(`已复制 Gist ID：${gid}`, 'success')).catch(() => setSyncModalMessage(`Gist ID：${gid}`, 'info'));
    } else {
      setSyncModalMessage(`请手动复制 Gist ID：${gid}`, 'info');
    }
  });

  document.getElementById('syncSaveCfgBtn').addEventListener('click', () => {
    const { token, gistId, passphrase } = commitSyncModalFormToStorage();
    if (passphrase && passphrase.length < 6) {
      setSyncModalMessage('配置已保存，但主密码不足 6 位，推送前请设满 6 位以上。', 'info');
    } else {
      setSyncModalMessage(`配置已保存至本机（${token ? '已填入 Token' : '未填 Token'}，${gistId ? 'Gist ID 已保存' : '未设 Gist ID'}）。`, 'success');
    }
  });

  document.getElementById('syncClearCfgBtn').addEventListener('click', () => {
    document.getElementById('syncTokenInput').value = '';
    document.getElementById('syncGistIdInput').value = '';
    document.getElementById('syncPassphraseInput').value = '';
    setStoredToken('', false);
    setStoredPassphrase('', false);
    syncConfig = {
      gistId: '',
      rememberToken: true,
      rememberPass: false,
      autoPush: true,
      autoPull: true,
      lastSyncAt: '',
      lastRemoteUpdatedAt: '',
      dirty: false,
      lastError: '',
      status: 'idle'
    };
    saveSyncConfigToStorage();
    hideSyncConflictBox();
    updateSyncStatusUI();
    setSyncModalMessage('已清除本机保存的 Token、Gist ID 与主密码（本地月度账本与清单未删除）。', 'info');
  });

  const handlePush = async force => {
    const { token, gistId, passphrase } = commitSyncModalFormToStorage();
    try {
      const res = await pushVaultToGist({ force, tokenOverride: token, gistIdOverride: gistId, passphraseOverride: passphrase });
      if (res && !res.skipped) {
        setSyncModalMessage(
          res.created
            ? `已加密并新建私有 Gist！请妥善保存 Gist ID：${res.gistId}`
            : `已加密并同步推送至私有 Gist（${res.gistId}）`,
          'success'
        );
        showToast(res.created ? '已新建私有 Secret Gist 并完成加密备份' : '已加密推送到私有 Gist');
      }
    } catch (err) {
      setSyncModalMessage(err && err.message ? err.message : '推送失败', 'error');
    }
  };

  const handlePull = async () => {
    const { token, gistId, passphrase } = commitSyncModalFormToStorage();
    try {
      const res = await pullVaultFromGist({ tokenOverride: token, gistIdOverride: gistId, passphraseOverride: passphrase });
      if (res && !res.skipped) {
        setSyncModalMessage(`已从私有 Gist 拉取并解密恢复 ${res.count} 条月度记录、执行清单与 G5 目标！`, 'success');
        showToast(`云端解密同步完成（${res.count} 条记录）`);
      }
    } catch (err) {
      setSyncModalMessage(err && err.message ? err.message : '拉取或解密失败', 'error');
    }
  };

  document.getElementById('syncPushBtn').addEventListener('click', () => handlePush(false));
  document.getElementById('syncPullBtn').addEventListener('click', () => handlePull());
  document.getElementById('syncConflictPullBtn').addEventListener('click', () => handlePull());
  document.getElementById('syncConflictForcePushBtn').addEventListener('click', () => handlePush(true));

  document.getElementById('exportEncVaultBtn').addEventListener('click', async () => {
    const passphrase = document.getElementById('syncPassphraseInput').value || getStoredPassphrase();
    try {
      const envelope = await encryptVaultPayload(buildVaultPayload(), passphrase);
      const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `sg_fire_v70_encrypted_${new Date().toISOString().slice(0, 10)}.firevault.json`;
      a.click();
      URL.revokeObjectURL(url);
      setSyncModalMessage('已导出 AES-256-GCM 全密文保险库文件，可安全存放网盘或隔空投送。', 'success');
    } catch (err) {
      setSyncModalMessage(err && err.message ? err.message : '导出加密保险库失败', 'error');
    }
  });

  document.getElementById('importEncVaultInput').addEventListener('change', e => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const passphrase = document.getElementById('syncPassphraseInput').value || getStoredPassphrase();
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        const decrypted = await decryptVaultEnvelope(parsed, passphrase);
        applyVaultPayload(decrypted, { markDirty: true });
        setSyncModalMessage(`成功解密并导入 ${decrypted.monthlyLogs.length} 条记录、执行清单与 G5 目标！`, 'success');
        showToast(`成功解密导入 ${decrypted.monthlyLogs.length} 条记录`);
      } catch (err) {
        setSyncModalMessage(err && err.message ? err.message : '导入加密文件失败', 'error');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  });
}

// ==================== 11. DEVICE PAIRING & UNLOCK ====================
// A pairing link carries {token, gistId} encrypted with the vault passphrase (PBKDF2 + AES-256-GCM).
// It lives in the URL fragment (#pair=...), which browsers never send to the server.
function b64urlEncode(str) {
  return btoa(unescape(encodeURIComponent(str))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(str) {
  let s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return decodeURIComponent(escape(atob(s)));
}

async function generatePairingLink() {
  const tokenInput = document.getElementById('syncTokenInput');
  const gistInput = document.getElementById('syncGistIdInput');
  const token = (getStoredToken() || (tokenInput && tokenInput.value) || '').trim();
  const gistId = (syncConfig.gistId || (gistInput && gistInput.value) || '').trim();
  const pass = getEffectivePassphrase();
  if (!token || !gistId) throw new Error('请先在本机完成一次「加密推送到云端」，拿到 Gist ID 后再生成配对码');
  if (!pass || String(pass).length < 6) throw new Error('请先输入至少 6 位的主密码');
  const env = await encryptVaultPayload({ t: token, g: gistId, updatedAt: new Date().toISOString() }, pass);
  const compact = { v: 1, n: env.iter, s: env.salt, i: env.iv, c: env.ciphertext };
  return `${location.origin}${location.pathname}#pair=${b64urlEncode(JSON.stringify(compact))}`;
}

function renderPairingQr(link) {
  const box = document.getElementById('pairQr');
  if (!box) return;
  if (typeof qrcode !== 'function') {
    box.innerHTML = '<span class="text-[11px] text-slate-500 p-2 text-center">二维码组件未加载，请复制链接到手机打开</span>';
    return;
  }
  const qr = qrcode(0, 'M');
  qr.addData(link);
  qr.make();
  box.innerHTML = qr.createSvgTag({ cellSize: 3, margin: 2, scalable: true });
  const svg = box.querySelector('svg');
  if (svg) { svg.setAttribute('width', '100%'); svg.setAttribute('height', '100%'); }
}

let pendingPairEnvelope = null;

function setPairMsg(text, type) {
  const el = document.getElementById('pairMsg');
  if (!el) return;
  if (!text) { el.classList.add('hidden'); el.textContent = ''; return; }
  el.textContent = text;
  el.className = `rounded-lg px-3 py-2 text-xs font-medium ${type === 'error' ? 'bg-rose-50 text-rose-800 border border-rose-200' : 'bg-emerald-50 text-emerald-800 border border-emerald-200'}`;
}

function openPairModal() {
  const m = document.getElementById('pairModal');
  if (!m) return;
  setPairMsg('');
  m.classList.remove('hidden'); m.classList.add('flex'); m.setAttribute('aria-hidden', 'false');
  setTimeout(() => { const i = document.getElementById('pairPassInput'); if (i) i.focus(); }, 50);
}
function closePairModal() {
  const m = document.getElementById('pairModal');
  if (!m) return;
  m.classList.add('hidden'); m.classList.remove('flex'); m.setAttribute('aria-hidden', 'true');
  pendingPairEnvelope = null;
  try { history.replaceState(null, '', `${location.pathname}#monthly`); } catch (e) {}
}

// Returns true when the page was opened from a pairing link (the modal then owns the first sync).
function handlePairingHash() {
  const h = String(location.hash || '');
  if (!h.startsWith('#pair=')) return false;
  try {
    const c = JSON.parse(b64urlDecode(h.slice(6)));
    if (!c || !c.s || !c.i || !c.c) throw new Error('bad');
    pendingPairEnvelope = { salt: c.s, iv: c.i, ciphertext: c.c, iter: c.n };
    openPairModal();
  } catch (e) {
    showToast('配对链接无效或不完整，请在原设备重新生成');
    try { history.replaceState(null, '', `${location.pathname}#monthly`); } catch (e2) {}
    return false;
  }
  return true;
}

async function confirmPairing() {
  const pass = (document.getElementById('pairPassInput').value || '');
  const remember = document.getElementById('pairRememberPass').checked;
  if (!pendingPairEnvelope) { closePairModal(); return; }
  const btn = document.getElementById('pairConfirmBtn');
  btn.disabled = true; btn.textContent = '解密中…';
  try {
    const cfg = await decryptEnvelopeRaw(pendingPairEnvelope, pass);
    if (!cfg || !cfg.t || !cfg.g) throw new Error('配对内容不完整');
    setStoredToken(cfg.t, true);
    syncConfig.gistId = String(cfg.g);
    syncConfig.rememberToken = true;
    syncConfig.rememberPass = remember;
    syncConfig.lastRemoteUpdatedAt = '';
    syncConfig.dirty = false;
    saveSyncConfigToStorage();
    setStoredPassphrase(pass, remember);
    populateSyncModalFields();
    setPairMsg('配对成功，正在从云端拉取数据…', 'ok');
    const res = await pullVaultFromGist({ silent: false });
    closePairModal();
    updateUnlockBar();
    showToast(`这台设备已接入云同步${res && res.count ? `（${res.count} 条月度记录）` : ''}`);
  } catch (err) {
    setPairMsg(err && err.message ? err.message : '配对失败', 'error');
  } finally {
    btn.disabled = false; btn.textContent = '解锁并同步';
  }
}

// ---- unlock bar: sync configured, but this browser session has no passphrase ----
let unlockDismissed = false;
function updateUnlockBar() {
  const bar = document.getElementById('unlockBar');
  if (!bar) return;
  const need = Boolean(getStoredToken()) && Boolean(syncConfig.gistId) && !getStoredPassphrase() && !unlockDismissed;
  bar.classList.toggle('hidden', !need);
}

async function fetchRemoteEnvelope(token, gistId) {
  const remote = await githubGistRequest(`/gists/${encodeURIComponent(gistId)}`, 'GET', token);
  const f = remote && remote.files && remote.files[VAULT_FILE_NAME];
  if (!f) throw new Error(`该 Gist 中未找到加密文件 ${VAULT_FILE_NAME}`);
  let raw = f.content || '';
  if ((f.truncated || !raw) && f.raw_url) raw = await (await fetch(f.raw_url, { cache: 'no-store' })).text();
  return JSON.parse(raw);
}

async function unlockSync() {
  const input = document.getElementById('unlockPassInput');
  const msg = document.getElementById('unlockMsg');
  const pass = input.value || '';
  msg.textContent = '';
  if (pass.length < 6) { msg.textContent = '主密码至少 6 位'; return; }
  const btn = document.getElementById('unlockBtn');
  btn.disabled = true; btn.textContent = '验证中…';
  try {
    // verify against the remote vault first, so a mistyped passphrase can never re-encrypt the cloud copy
    await decryptVaultEnvelope(await fetchRemoteEnvelope(getStoredToken(), syncConfig.gistId), pass);
    setStoredPassphrase(pass, document.getElementById('unlockRemember').checked);
    input.value = '';
    updateUnlockBar();
    updateSyncStatusUI();
    if (syncConfig.dirty) markLocalVaultDirty();
    else await pullVaultFromGist({ silent: true, onlyIfNewer: true });
    showToast('已解锁，本次打开期间自动同步');
  } catch (err) {
    msg.textContent = err && err.message ? err.message : '解锁失败';
  } finally {
    btn.disabled = false; btn.textContent = '解锁并同步';
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const on = (id, ev, fn) => { const el = document.getElementById(id); if (el) el.addEventListener(ev, fn); };
  on('pairGenBtn', 'click', async () => {
    try {
      commitSyncModalFormToStorage();
      const link = await generatePairingLink();
      document.getElementById('pairOut').classList.remove('hidden');
      document.getElementById('pairLinkInput').value = link;
      renderPairingQr(link);
      setSyncModalMessage('配对码已生成：用手机相机扫码打开，输入主密码即可接入。', 'success');
    } catch (err) {
      setSyncModalMessage(err && err.message ? err.message : '生成失败', 'error');
    }
  });
  on('pairCopyBtn', 'click', async () => {
    const v = document.getElementById('pairLinkInput').value;
    try { await navigator.clipboard.writeText(v); showToast('配对链接已复制'); }
    catch (e) { document.getElementById('pairLinkInput').select(); }
  });
  on('pairConfirmBtn', 'click', confirmPairing);
  on('pairPassInput', 'keydown', e => { if (e.key === 'Enter') confirmPairing(); });
  on('pairCancelBtn', 'click', closePairModal);
  on('unlockBtn', 'click', unlockSync);
  on('unlockPassInput', 'keydown', e => { if (e.key === 'Enter') unlockSync(); });
  on('unlockDismissBtn', 'click', () => { unlockDismissed = true; updateUnlockBar(); });
});

