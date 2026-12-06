// Copying text to the clipboard

import { el } from '/src/core/constants.js';

// The clipboard API only works over https and on localhost, so elsewhere, such as a server on
// the local network, copy from a hidden field instead. Focus goes back to where it was.
const copyWithField = (text) => {
    const active = document.activeElement;
    const field = el('textarea', null, { value: text, readOnly: true });
    field.style.cssText = 'position: fixed; top: 0; left: -9999px; opacity: 0;';
    // Inside an open dialog where there is one, so a dialog that holds the focus does not stop the selection
    (active?.closest?.('.modal-overlay') || document.body).appendChild(field);
    field.select();
    field.setSelectionRange(0, text.length);
    let copied = false;
    try {
        copied = document.execCommand('copy');
    } catch {
        copied = false;
    }
    field.remove();
    active?.focus?.({ preventScroll: true });
    return copied;
};

// Resolves true when the text is on the clipboard, false where nothing can copy
export const copyText = async (text) => {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        return copyWithField(text);
    }
};
