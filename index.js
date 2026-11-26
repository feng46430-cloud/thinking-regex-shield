/**
 * Thinking Regex Shield (思维链正则隔离盾)
 *
 * Uses SillyTavern's native MessageFormatter pipeline hooks:
 *   1. BEFORE_REGEX (EARLIEST): Stashes the inner body of <thinking>...</thinking>
 *      or <think>...</think> (including live-streaming unclosed thinking blocks)
 *      behind an inert alphanumeric token, while keeping the outer tags intact so
 *      CoT-beautifier regexes still match and style the thinking box.
 *      No Global, Preset, or Character regex can trigger on tags/text inside thinking.
 *   2. AFTER_MARKDOWN (LATEST, before DOMPurify): Restores the stashed thinking
 *      body with safe HTML escaping (&, <, >) — preserving raw newlines inside
 *      <textarea> and converting newlines to <br> outside <textarea>.
 */
(function () {
    'use strict';

    const EXT_NAME = 'thinking-regex-shield';
    if (window.__thinkingRegexShieldLoaded) {
        return;
    }
    window.__thinkingRegexShieldLoaded = true;

    // Matches closed <thinking>...</thinking> / <think>...</think> near start of message
    // (greedy up to the final closing tag so quoting `</thinking>` inside thinking never breaks the shield)
    const CLOSED_PAIR_RE = /^([\s\S]{0,160}?<(think(?:ing)?)>)([\s\S]*)(<\/\2>)/i;
    // Matches prefill case where opening tag was in prompt and message starts directly with thought + </thinking>
    const CLOSED_ONLY_RE = /^([\s\S]+)(<\/think(?:ing)?>)/i;
    // Matches live-streaming unclosed <thinking>... / <think>... near start of message
    const STREAMING_OPEN_RE = /^([\s\S]{0,160}?<(think(?:ing)?)>)([\s\S]+)$/i;
    const HAS_THINK_TAG_RE = /<\/?think(?:ing)?>/i;
    const TOKEN_SCAN_RE = /THSHIELDTOKEN(\d+)END/g;

    const stash = new Map();
    let seq = 0;

    function escapeHtml(str) {
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    function beforeRegexHook(mes, ctx) {
        if (typeof mes !== 'string' || !mes) return mes;
        if (ctx && (ctx.isUser || ctx.isSystem || ctx.isReasoning)) return mes;
        if (!HAS_THINK_TAG_RE.test(mes)) return mes;

        // Fail-safe cap against leaked tokens if an unrelated hook throws mid-pipeline
        if (stash.size > 32) {
            stash.clear();
        }

        let match = CLOSED_PAIR_RE.exec(mes);
        if (match) {
            const inner = match[3];
            if (!inner) return mes;
            const id = String(++seq);
            const token = `THSHIELDTOKEN${id}END`;
            stash.set(id, inner);
            return match[1] + token + match[4] + mes.slice(match[0].length);
        }

        match = CLOSED_ONLY_RE.exec(mes);
        if (match) {
            const inner = match[1];
            const id = String(++seq);
            const token = `THSHIELDTOKEN${id}END`;
            stash.set(id, inner);
            return token + match[2] + mes.slice(match[0].length);
        }

        match = STREAMING_OPEN_RE.exec(mes);
        if (match) {
            const inner = match[3];
            const id = String(++seq);
            const token = `THSHIELDTOKEN${id}END`;
            stash.set(id, inner);
            return match[1] + token;
        }

        return mes;
    }

    function afterMarkdownHook(mes) {
        if (typeof mes !== 'string' || stash.size === 0 || !mes.includes('THSHIELDTOKEN')) {
            return mes;
        }

        const usedIds = new Set();

        // First restore occurrences inside <textarea ...>...</textarea> keeping raw newlines
        let out = mes.replace(/(<textarea\b[^>]*>)([\s\S]*?)(<\/textarea>)/gi, (_full, open, body, close) => {
            if (!body.includes('THSHIELDTOKEN')) return _full;
            const replaced = body.replace(TOKEN_SCAN_RE, (tok, id) => {
                if (!stash.has(id)) return tok;
                usedIds.add(id);
                return escapeHtml(stash.get(id));
            });
            return open + replaced + close;
        });

        // Then restore any remaining occurrences outside <textarea> (e.g. fallback span or live streaming)
        if (out.includes('THSHIELDTOKEN')) {
            out = out.replace(TOKEN_SCAN_RE, (tok, id) => {
                if (!stash.has(id)) return tok;
                usedIds.add(id);
                return escapeHtml(stash.get(id)).replace(/\r?\n/g, '<br>');
            });
        }

        for (const id of usedIds) {
            stash.delete(id);
        }
        return out;
    }

    function registerHooks() {
        const st = window.SillyTavern;
        if (!st || typeof st.getContext !== 'function') return false;
        const ctx = st.getContext();
        const mf = ctx && ctx.messageFormatter;
        if (!mf || typeof mf.addHook !== 'function') return false;

        mf.addHook(beforeRegexHook, {
            stage: mf.stage.BEFORE_REGEX,
            order: mf.order.EARLIEST,
        });
        mf.addHook(afterMarkdownHook, {
            stage: mf.stage.AFTER_MARKDOWN,
            order: mf.order.LATEST,
        });

        console.log(`[${EXT_NAME}] Registered BEFORE_REGEX + AFTER_MARKDOWN thinking shield hooks.`);
        return true;
    }

    // Expose hook references for debugging/testing
    window.__thinkingRegexShield = { beforeRegexHook, afterMarkdownHook, registerHooks };

    if (!registerHooks()) {
        // Fallback: wait briefly for SillyTavern context initialization
        let attempts = 0;
        const timer = setInterval(() => {
            attempts++;
            if (registerHooks() || attempts >= 50) {
                clearInterval(timer);
            }
        }, 100);
    }
})();
