export const $ = (id) => document.getElementById(id)
export const escape = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
export const icon = (name) =>
  '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" class="i i-' +
  name +
  '">' +
  ICONS[name] +
  '</svg>'
export const button = (action, symbol, title, disabled = false) =>
  '<button type="button" class="icon" data-action="' +
  action +
  '" title="' +
  title +
  '" aria-label="' +
  title +
  '" ' +
  (disabled ? 'disabled' : '') +
  '>' +
  icon(symbol) +
  '</button>'
export const entry = (id, symbol, label, help = '') =>
  '<button class="entry" id="' +
  id +
  '">' +
  icon(symbol) +
  '<span>' +
  label +
  (help ? '<small>' + help + '</small>' : '') +
  '</span>' +
  icon('ChevronRight') +
  '</button>'
export function hydrate() {
  document.querySelectorAll('[data-icon]').forEach((el) => (el.outerHTML = icon(el.dataset.icon)))
}
let hideToast
export function toast(message) {
  clearTimeout(hideToast)
  $('toast').textContent = message
  $('toast').hidden = false
  hideToast = setTimeout(() => ($('toast').hidden = true), 3400)
}
export function dialog(title, html) {
  $('title').textContent = title
  $('content').innerHTML = html
  $('close').hidden = false
  $('problem').hidden = true
  $('modal').oncancel = null
  if (!$('modal').open) $('modal').showModal()
  else $('close').focus()
}
export function dismiss() {
  $('modal').close()
}
export function report(error) {
  const text = error.message || String(error)
  if (!$('modal').open) return toast(text)
  $('problem').textContent = text
  $('problem').hidden = false
}
export const num = (key, low, high) => {
  const field = $(key)
  if (!field.value || !Number.isInteger(+field.value) || +field.value < low || +field.value > high) {
    throw Error(
      (field.getAttribute('aria-label') || 'Value') +
        ' must be a whole number from ' +
        low +
        ' to ' +
        high +
        '.',
    )
  }
  return +field.value
}
export function keys() {
  const shortcuts = [
    ['Play / pause', 'Space'],
    ['Stop and return', 'Esc'],
    ['Set loop points', 'A', 'B'],
    ['Loop on / off', 'L'],
    ['Seek 1 second', '←', '→'],
    ['Seek 0.1 second', 'Shift', '← / →'],
    ['Next section', 'N'],
    ['Start / stop routine', 'R'],
    ['Add loop', 'Q'],
    ['Speed ±5%', '[', ']'],
    ['Metronome', 'M'],
    ['Tap tempo', 'T'],
    ['Beat snapping', 'S'],
    ['Zoom / fit', '−', '+', '0'],
    ['Open audio', 'O'],
    ['Undo / redo', 'Ctrl or ⌘', 'Z / Shift Z'],
  ]
  dialog(
    'Keyboard shortcuts',
    '<div class="shortcuts">' +
      shortcuts
        .map(
          ([name, ...keys]) =>
            '<div>' +
            name +
            '<span>' +
            keys.map((k) => '<kbd>' + k + '</kbd>').join(' ') +
            '</span></div>',
        )
        .join('') +
      '</div><p>Drag A and B or enter times in minutes:seconds.milliseconds. Hold Alt while dragging to bypass snapping. Focus a marker and use arrows, or Shift + arrows for 10 ms adjustments.</p>' +
      '<p>Tap the waveform to seek. Seeking outside a loop turns looping off. Use the scrollbar under a zoomed waveform to move the view.</p>',
  )
}
