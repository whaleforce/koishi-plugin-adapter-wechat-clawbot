// 登录页 HTML（与 web.ts 分离，便于独立预览/测试）
import { normalizeLocale, translate } from './i18n'

export function pageHtml(token: string, closed: boolean, basePath = '/wechat-clawbot', locale = 'zh-CN') {
  const lang = normalizeLocale(locale) || 'zh-CN'
  const t = (key: string) => translate(lang, 'wechat-clawbot.login.' + key)
  const logoSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="34 34 323 323" preserveAspectRatio="xMidYMid meet"><rect x="34" y="34" width="323" height="323" rx="32" fill="#de4847"/><circle cx="161" cy="128" r="17" fill="#ffffff"/><circle cx="231" cy="128" r="17" fill="#ffffff"/></svg>'
  const logo = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(logoSvg)
  const css = 'html,body{height:100%}*{box-sizing:border-box}body{margin:0;background:#2c2c2c;color:#353535;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;padding:20px}' +
    '.card{position:relative;width:360px;max-width:calc(100vw - 32px);min-height:360px;background:#fff;border-radius:6px;padding:34px 28px 24px;text-align:center;box-shadow:0 18px 50px rgba(0,0,0,.22);display:flex;flex-direction:column;justify-content:center}' +
    '.login-view{display:flex;flex-direction:column;align-items:center;width:100%}' +
    '.title{font-size:20px;font-weight:500;margin:0 0 6px;color:#191919}' +
    '.hint{font-size:12px;color:#9e9e9e;margin:0;line-height:1.6}' +
    '.qr-wrap{position:relative;width:224px;height:224px;margin:22px auto 16px;display:flex;align-items:center;justify-content:center}' +
    '#qr{width:220px;height:220px;display:block}' +
    '.qr-logo{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:48px;height:48px;padding:5px;background:#fff;border-radius:8px;display:flex;align-items:center;justify-content:center;box-shadow:0 0 0 1px rgba(0,0,0,.04)}' +
    '.qr-logo img{width:100%;height:100%;display:block}' +
    '.status{font-size:12px;color:#666;min-height:20px;margin:0 0 14px;line-height:1.5;text-align:center}' +
    '.status[data-state="confirmed"]{color:#07c160}' +
    '.status[data-state="closed"]{color:#9e9e9e}' +
    '.status[data-state="expired"]{color:#d9534f}' +
    '.status[data-state="error"]{color:#d9534f}' +
    '.pin-view{display:none;flex-direction:column;align-items:center;width:100%;min-height:300px;padding:0}' +
    '.pin-avatar{display:block;width:88px;height:88px;border-radius:12px;margin:22px 0 22px;object-fit:cover}' +
    '.pin-input{width:100%;max-width:220px;padding:11px 12px;border:1px solid #ddd;border-radius:4px;outline:none;font-size:15px;text-align:center;letter-spacing:2px;margin:0 0 12px;color:#191919}' +
    '.pin-input:focus{border-color:#07c160}' +
    '.pin-error{font-size:12px;color:#d9534f;min-height:16px;margin:0 0 10px;line-height:1.5;max-width:220px}' +
    '.pin-error:empty{display:none}' +
    '.pin-btn{width:100%;max-width:220px;padding:10px 0;font-size:14px}' +
    '.pin-cancel{margin-top:auto;padding-top:18px}' +
    'button:disabled{opacity:.6;cursor:default}' +
    '.actions{display:flex;gap:10px;justify-content:center;flex-wrap:wrap}' +
    'button{border:0;border-radius:4px;padding:9px 16px;font-size:13px;cursor:pointer}button.primary{background:#07c160;color:#fff}button.primary:hover{background:#06ad56}button.link{background:transparent;color:#9e9e9e}button.link:hover{color:#666}' +
    '.result-view{display:none;flex-direction:column;align-items:center;justify-content:flex-start;width:100%;min-height:300px;padding:20px 0 0}' +
    '.result-avatar{display:block;width:88px;height:88px;border-radius:12px;margin:0 0 18px;object-fit:cover}' +
    '.result-title{font-size:18px;font-weight:500;margin:0 0 8px;color:#191919}' +
    '.result-title.success{color:#07c160;font-size:20px;margin-top:4px}' +
    '.result-text{font-size:12px;color:#888;margin:0 0 16px;line-height:1.6;text-align:center;max-width:260px}' +
    '.result-cancel{margin-top:auto}' +
    '.result-actions{margin-top:auto;display:flex;gap:10px;justify-content:center;width:100%;padding-top:18px}' +
    '.footer{font-size:11px;color:#bbb;margin:18px 0 0}' +
    '@media(max-width:420px){.card{padding:30px 20px 20px}.qr-wrap{width:200px;height:200px}#qr{width:196px;height:196px}}' + '.lang{display:flex;align-items:center;justify-content:center;gap:6px;font-size:12px;line-height:1;margin-top:12px;color:#bbb}.lang button{padding:0;border:0;background:transparent;color:#bbb;font-size:12px;line-height:1;cursor:pointer}.lang button.active{color:#07c160;font-weight:600}.lang-sep{color:#666}'

  const langSwitch = '<div class="lang" role="group" aria-label="' + t('languageLabel') + '">' +
    '<button type="button" class="lang-btn' + (lang === 'zh-CN' ? ' active' : '') + '" data-lang="zh-CN" aria-pressed="' + (lang === 'zh-CN') + '" onclick="switchLang(\'zh-CN\')">简体中文</button>' +
    '<span class="lang-sep">|</span>' +
    '<button type="button" class="lang-btn' + (lang === 'en-US' ? ' active' : '') + '" data-lang="en-US" aria-pressed="' + (lang === 'en-US') + '" onclick="switchLang(\'en-US\')">English</button>' +
    '</div>'
  const body = '<div id="loginView" class="login-view" style="display:' + (closed ? 'none' : 'flex') + '">' +
    '<h1 class="title">' + t('pageTitle') + '</h1>' +
    '<p class="hint">' + t('pageHint') + '</p>' +
    '<div id="qrWrap" class="qr-wrap"><img id="qr" alt="' + t('qrAlt') + '"><span id="logo" class="qr-logo"><img src="' + logo + '" alt=""></span></div>' +
    '<p id="status" class="status" data-state="wait" aria-live="polite">' + t('connecting') + '</p>' +
    '<div id="actions" class="actions"><button id="refreshBtn" class="primary" onclick="refresh()">' + t('refresh') + '</button><button class="link" onclick="window.close()">' + t('close') + '</button></div>' +
    '</div>' +
    '<div id="pinView" class="pin-view">' +
    '<h1 class="title">' + t('pinTitle') + '</h1>' +
    '<p class="hint">' + t('pinHint') + '</p>' +
    '<img class="pin-avatar" src="' + logo + '" alt="">' +
    '<input id="code" class="pin-input" inputmode="numeric" autocomplete="one-time-code">' +
    '<p id="pinError" class="pin-error" aria-live="polite"></p>' +
    '<button id="confirmBtn" class="primary pin-btn" type="button" onclick="verify()">' + t('confirm') + '</button>' +
    '<div class="actions pin-cancel"><button class="link" type="button" onclick="cancelPin()">' + t('cancel') + '</button></div>' +
    '</div>' +
    '<div id="resultView" class="result-view" style="display:' + (closed ? 'flex' : 'none') + '">' +
    '<img id="resultLogo" class="result-avatar" src="' + logo + '" alt="">' +
    '<h2 id="resultTitle" class="result-title">' + (closed ? t('closedTitle') : '') + '</h2>' +
    '<p id="resultText" class="result-text">' + (closed ? t('closedText') : '') + '</p>' +
    '<div class="result-actions"><button class="link result-cancel" onclick="window.close()">' + t('close') + '</button></div>' +
    '</div>' +
    '<p id="footer" class="footer" style="display:' + (closed ? 'none' : 'block') + '">' + t('footer') + '</p>'

  const tokenLiteral = JSON.stringify(token).replace(/</g, '\\u003c')
  const baseLiteral = JSON.stringify(basePath).replace(/</g, '\\u003c')
  const messages = {
    closedTitle: t('closedTitle'),
    bindedTitle: t('bindedTitle'),
    expiredTitle: t('expiredTitle'),
    closedText: t('closedText'),
    successTitle: t('successTitle'),
    successText: t('successText'),
    connectionLost: t('connectionLost'),
    verifyRequired: t('verifyRequired'),
    verifying: t('verifying'),
    submitFailed: t('submitFailed'),
    refreshFailed: t('refreshFailed'),
  }
  const messagesLiteral = JSON.stringify(messages).replace(/</g, '\\u003c')
  const script = 'var token=' + tokenLiteral + ',base=' + baseLiteral + ',M=' + messagesLiteral + ',L=' + JSON.stringify(lang) + ',timer=null,pinShown=false,stopped=false,polling=false;' +
    'function switchLang(l){if(l===L)return;try{document.cookie="wechat-clawbot-locale="+encodeURIComponent(l)+"; Path=/; Max-Age=31536000; SameSite=Lax"}catch(e){}var u=new URL(location.href);u.searchParams.set("lang",l);location.replace(u.toString())}' +
    'function readCookie(n){var m=document.cookie.match(new RegExp("(?:^|; )"+n+"=([^;]*)"));return m?decodeURIComponent(m[1]):""}' +
    'function preferredLocale(){try{var raw=localStorage.getItem("koishi.console.config");if(raw){var v=JSON.parse(raw);v=String(v&&v.locale||"").toLowerCase();if(v.indexOf("zh")===0)return"zh-CN";if(v.indexOf("en")===0)return"en-US"}}catch(e){}var n=(navigator.language||"").toLowerCase();if(n.indexOf("zh")===0)return"zh-CN";if(n.indexOf("en")===0)return"en-US";return""}' +
    'if(!new URLSearchParams(location.search).has("lang")&&!readCookie("wechat-clawbot-locale")){var want=preferredLocale();if(want&&want!==L){var next=new URL(location.href);next.searchParams.set("lang",want);location.replace(next.toString())}}' +
    'function el(id){return document.getElementById(id)}' +
    'function setStatus(t,state){var s=el("status");s.textContent=t||"";s.dataset.state=state||""}' +
    'function showLogin(){el("loginView").style.display="flex";el("pinView").style.display="none";el("resultView").style.display="none";el("footer").style.display="block"}' +
    'function showPin(){el("loginView").style.display="none";el("pinView").style.display="flex";el("resultView").style.display="none";el("footer").style.display="none";if(!pinShown){pinShown=true;try{el("code").focus()}catch(e){}}}' +
    'function showResult(kind,title,text){var l=el("resultLogo"),t=el("resultTitle"),x=el("resultText");var success=kind==="success";l.style.display="block";t.className=success?"result-title success":"result-title";t.textContent=title;x.textContent=text||"";x.style.display=text?"block":"none";el("loginView").style.display="none";el("pinView").style.display="none";el("resultView").style.display="flex";el("footer").style.display="none"}' +
    'function showClosed(message,state,reason){stopped=true;clearTimeout(timer);var binded=reason==="binded";var title=state==="expired"||reason==="expired"?M.expiredTitle:binded?M.bindedTitle:M.closedTitle;showResult(state==="expired"||binded?"warning":"info",title,message||M.closedText)}' +
    'function render(s){if(!s)return;' +
    'if(s.state==="closed"||(s.state==="expired"&&s.terminal!==false)){showClosed(s.message,s.state,s.reason);return}' +
    'if(s.state==="confirmed"||s.state==="success"){stopped=true;clearTimeout(timer);showResult("success",M.successTitle,M.successText);return}' +
    'if(s.needPin){showPin();return}' +
    'pinShown=false;if(el("pinError"))el("pinError").textContent="";showLogin();setStatus(s.message||s.state,s.state);' +
    'var qr=el("qr");if(s.qrUrl&&qr.getAttribute("src")!==s.qrUrl)qr.setAttribute("src",s.qrUrl);el("qrWrap").style.display="flex"}' +
    'function poll(){if(stopped||polling)return;polling=true;fetch(base+"/status?token="+encodeURIComponent(token)+"&lang="+encodeURIComponent(L)).then(function(r){return r.json()}).then(render).catch(function(){if(!stopped&&el("loginView").style.display!=="none")setStatus(M.connectionLost,"error")}).then(function(){polling=false;if(!stopped)timer=setTimeout(poll,1000)})}' +
    'function verify(){var c=el("code").value.trim();if(!c){el("pinError").textContent=M.verifyRequired;return}' +
    'var b=el("confirmBtn");b.disabled=true;el("pinError").textContent="";' +
    'fetch(base+"/verify",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token:token,code:c})}).then(function(r){return r.json().catch(function(){return {}}).then(function(d){if(!r.ok)throw new Error((d&&d.message)||M.submitFailed)})}).then(function(){el("code").value="";el("pinError").textContent=M.verifying;poll()}).catch(function(e){el("pinError").textContent=e.message||M.submitFailed}).then(function(){b.disabled=false})}' +
    'function cancelPin(){fetch(base+"/cancel",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token:token})}).then(function(r){return r.json().catch(function(){return {}}).then(function(d){if(!r.ok)throw new Error((d&&d.message)||M.submitFailed);poll()})}).catch(function(e){el("pinError").textContent=e.message||M.submitFailed})}' +
    'function refresh(){fetch(base+"/refresh",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token:token})}).then(function(r){if(!r.ok)throw new Error();poll()}).catch(function(){setStatus(M.refreshFailed,"error")})}' +
    'el("code").addEventListener("keydown",function(e){if(e.key==="Enter")verify()});' +
    'poll();'

  return '<!doctype html><html lang="' + lang + '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>' + t('pageTitle') + '</title><style>' + css + '</style></head><body><main class="card">' + body + '</main>' + langSwitch + '<script>' + script + '</script></body></html>'
}