import { createHash } from "node:crypto";

/**
 * One inline show/hide control for the careers account pages.
 * The script text is hashed into script-src. It does not use unsafe-inline.
 */
export const SEEKER_PASSWORD_TOGGLE_SCRIPT =
  "(function(){document.querySelectorAll('button.pw-eye').forEach(function(btn){btn.addEventListener('click',function(){var id=btn.getAttribute('aria-controls');var input=id&&document.getElementById(id);if(!input)return;var show=input.type==='password';input.type=show?'text':'password';btn.setAttribute('aria-pressed',show?'true':'false');btn.setAttribute('aria-label',show?'Hide password':'Show password');btn.textContent=show?'Hide':'Show';});});document.querySelectorAll('form').forEach(function(form){form.addEventListener('submit',function(ev){var pw=form.querySelector('[data-pw-new]');var cf=form.querySelector('[data-pw-confirm]');if(!pw||!cf)return;var bad=pw.value!==cf.value;var line=form.querySelector('[data-pw-mismatch]');if(line)line.hidden=!bad;if(bad){ev.preventDefault();if(cf.focus)cf.focus();}});});})();";

export function seekerPasswordToggleTag(): string {
  return `<script id="pw-eye">${SEEKER_PASSWORD_TOGGLE_SCRIPT}</script>`;
}

export function seekerPasswordScriptHash(): string {
  return createHash("sha256").update(SEEKER_PASSWORD_TOGGLE_SCRIPT).digest("base64");
}

/** Allow this one script. Leaves every other source directive as it was. */
export function seekerPasswordCsp(csp: string): string {
  const token = `'sha256-${seekerPasswordScriptHash()}'`;
  if (csp.includes(token)) return csp;
  if (csp.includes("script-src ")) return csp.replace("script-src ", `script-src ${token} `);
  return `${csp}; script-src ${token}`;
}
