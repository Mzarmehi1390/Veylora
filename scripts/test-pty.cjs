const pty = require('node-pty');
console.log('SPAWNING');
try {
const p = pty.spawn('cmd.exe', [], { name: 'xterm-color', cols: 80, rows: 24, cwd: process.cwd(), env: process.env });
let out = '';
p.onData(d => { process.stdout.write('DATA:' + JSON.stringify(d) + '\n'); out += d; if (out.includes('PTY_OK')) { console.log('PTY_WORKS'); p.kill(); setTimeout(()=>process.exit(0),100); } });
p.write('echo PTY_OK\r');
setTimeout(() => { console.log('TIMEOUT_OUT=' + JSON.stringify(out.slice(-300))); try{p.kill()}catch{}; process.exit(1); }, 8000);
} catch(e) { console.log('SPAWN_ERROR', e.stack); }
