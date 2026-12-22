// Draws the frame from the state that main.js sends, and sends back what is pressed.

const $ = (id) => document.getElementById(id);
const { send, onState } = window.helm;

/** Makes the buttons of a row match the list, keeping the ones that stay so that they can grow smoothly. */
function fill(row, items, press, dress) {
  const old = new Map([...row.children].map((b) => [b.dataset.key, b]));
  items.forEach((item, i) => {
    let button = old.get(String(item.key));
    if (!button) {
      button = document.createElement('button');
      button.dataset.key = item.key;
      button.append(document.createElement('span'));
    }
    old.delete(String(item.key));
    button.firstChild.textContent = item.name;
    button.title = item.name;
    button.onclick = () => press(item);
    dress(button, item, i);
    if (row.children[i] !== button) row.insertBefore(button, row.children[i] ?? null);
  });
  for (const button of old.values()) button.remove();
}

const color = (n) => `c${n % 6}`;

onState((s) => {
  document.documentElement.dataset.palette = s.palette;
  document.documentElement.style.setProperty('--size', `${s.textSize}px`);
  document.body.className = s.side;
  $('frame').hidden = s.slim;
  $('slim').hidden = !s.slim;

  fill($('rail'), s.spots, (x) => send('spot', x.key), (b, x) => {
    b.className = `${color(x.color)}${x.open ? ' open' : ''}${x.current ? ' current' : ''}`;
    b.style.setProperty('--weight', x.weight.toFixed(3));
    if (x.current) b.setAttribute('aria-current', 'true');
    else b.removeAttribute('aria-current');
  });

  $('next-title').textContent = s.next.length ? `After ${s.after}, you usually open` : '';
  fill($('next'), s.next, (x) => send('next', x.key), (b, x, i) => (b.className = `pill ${color(i + 2)}`));
  $('open-title').hidden = !s.open.length;
  fill($('open'), s.open, (x) => send('window', x.key), (b, x, i) => (b.className = `pill ${color(i)}`));

  $('message').textContent = s.message;
  $('wrong').hidden = !s.canTakeBack;
  $('send').hidden = !s.send;
  $('send').disabled = !s.send?.can;
  $('send').textContent = s.send ? `To the ${s.send.name}` : '';
  $('battery').textContent = s.battery === null ? '' : `Battery ${s.battery}%`;
});

function tick() {
  const now = new Date();
  $('clock').textContent = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  $('date').textContent = now.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}
tick();
setInterval(tick, 1000);

$('corner').onclick = () => send('view', 'knows');
$('find').onclick = () => send('view', 'find');
$('wrong').onclick = () => send('wrong');
$('send').onclick = () => send('send');
$('clear').onclick = $('slim').onclick = () => send('slim');
send('ready');
