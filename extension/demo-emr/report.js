// FormData holds the names and values the browser would submit, so a test can read `new FormData(form)` too.
// Each <output> has aria-live="off", or a screen reader would read the whole form out at every pause in typing.
for (const form of document.forms) {
  const output = form.querySelector('output');
  const report = () => {
    const text = JSON.stringify(Object.fromEntries(new FormData(form)), null, 2);
    // Writing the same text again would clear a selection made in it
    if (output.textContent !== text) output.textContent = text;
  };
  report();
  // On a timer, because a script that sets a field's value fires no event. Not on a
  // button, because pressing one leaves the field, which fires the change event.
  setInterval(report, 250);
  // Enter in a one-line field submits its form
  form.addEventListener('submit', (event) => event.preventDefault());
}
