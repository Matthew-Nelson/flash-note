// These fields have no name, so they submit nothing themselves. Each keeps its data in a
// hidden input, the way a page's own code does, and that can differ from the screen.
const field = (id) => document.getElementById(id);

field('change-only').addEventListener('change', (event) => {
  field('change-only-data').value = event.target.value;
});

// Not innerText, which counts a blank line twice: Chrome writes one as a <br> alone in a <div>.
const isBlock = (node) => node instanceof Element && getComputedStyle(node).display !== 'inline';
const textOf = (parent) =>
  [...parent.childNodes].map((node) => {
    const startsLine = node.previousSibling && (isBlock(node) || isBlock(node.previousSibling));
    const text = node.nodeName === 'BR' ? '\n' : node instanceof Text ? node.data : textOf(node);
    // A line break that ends a block shows no extra line
    const endsBlock = !isBlock(node) && (!node.nextSibling || isBlock(node.nextSibling));
    return (startsLine ? '\n' : '') + (endsBlock ? text.replace(/\n$/, '') : text);
  }).join('');

field('rich-text').addEventListener('input', (event) => {
  field('rich-text-data').value = textOf(event.target);
});

// Like Slate: a paste goes into the editor's data, but typing reaches only the screen.
// Pasted text always goes at the end, because typed text makes the caret's place in the data unknowable.
field('paste-only').addEventListener('paste', (event) => {
  event.preventDefault();
  const text = event.clipboardData.getData('text/plain');
  field('paste-only-data').value += text;
  event.currentTarget.append(text);
});

// Chrome treats these two names for this computer as different sites
const other = new URL('/frame.html', location.href);
other.hostname = location.hostname === 'localhost' ? '127.0.0.1' : 'localhost';
field('other-site').src = other.href;
