# Minimal offline-mode Minecraft Java client for the map-art game test: it logs in, stays connected
# (keep-alive, ping, teleport and chunk-batch replies) and "uses" the item in its main hand every second,
# so an empty map the console gives it becomes a filled map that the game draws while the bot holds it.
# Stdlib only. Needs a server with online-mode=false and network-compression-threshold=-1.
# Packet ids: test/game-modes.sh passes them from the server's own --reports packets.json.
# usage: python mapbot.py <port> <packets.json> <protocol version> [name]
import json, socket, struct, sys, time, uuid

port, packets, proto = int(sys.argv[1]), json.load(open(sys.argv[2])), int(sys.argv[3])
name = sys.argv[4] if len(sys.argv) > 4 else 'bsbot'
pid = lambda st, d, n: packets[st][d]['minecraft:' + n]['protocol_id']

def varint(v):
    out = b''
    v &= 0xffffffff
    while True:
        b = v & 0x7f; v >>= 7
        out += bytes([b | (0x80 if v else 0)])
        if not v: return out

def read_varint(buf, i=0):
    v = s = 0
    while True:
        b = buf[i]; i += 1; v |= (b & 0x7f) << s; s += 7
        if not b & 0x80: return v, i

def string(s): b = s.encode(); return varint(len(b)) + b

sock = socket.create_connection(('127.0.0.1', port))
def send(packet_id, data=b''):
    body = varint(packet_id) + data
    sock.sendall(varint(len(body)) + body)

rbuf = b''
def recv():
    global rbuf
    while True:
        try:
            n, i = read_varint(rbuf)
            if len(rbuf) >= i + n:
                body = rbuf[i:i + n]; rbuf = rbuf[i + n:]
                p, j = read_varint(body); return p, body[j:]
        except IndexError: pass
        chunk = sock.recv(1 << 16)
        if not chunk: raise SystemExit('disconnected')
        rbuf += chunk

send(0, varint(proto) + string('127.0.0.1') + struct.pack('>H', port) + varint(2))  # handshake -> login
send(pid('login', 'serverbound', 'hello'), string(name) + uuid.uuid3(uuid.NAMESPACE_OID, 'OfflinePlayer:' + name).bytes)
state = 'login'
seq, last_use = 0, 0.0
sock.settimeout(0.2)
while True:
    try: p, d = recv()
    except socket.timeout: p = None
    if state == 'login' and p == pid('login', 'clientbound', 'login_finished'):
        send(pid('login', 'serverbound', 'login_acknowledged')); state = 'configuration'; print('login ok', flush=True)
    elif state == 'login' and p == pid('login', 'clientbound', 'login_compression'):
        raise SystemExit('server uses compression: set network-compression-threshold=-1')
    elif state == 'login' and p == pid('login', 'clientbound', 'login_disconnect'):
        raise SystemExit('login refused: ' + d.decode(errors='replace'))
    elif state == 'configuration':
        if p == pid('configuration', 'clientbound', 'select_known_packs'): send(pid('configuration', 'serverbound', 'select_known_packs'), d)
        elif p == pid('configuration', 'clientbound', 'keep_alive'): send(pid('configuration', 'serverbound', 'keep_alive'), d)
        elif p == pid('configuration', 'clientbound', 'ping'): send(pid('configuration', 'serverbound', 'pong'), d)
        elif p == pid('configuration', 'clientbound', 'finish_configuration'):
            send(pid('configuration', 'serverbound', 'finish_configuration')); state = 'play'; print('play', flush=True)
        elif p == pid('configuration', 'clientbound', 'disconnect'): raise SystemExit('kicked in configuration')
    elif state == 'play':
        if p == pid('play', 'clientbound', 'login'): send(pid('play', 'serverbound', 'player_loaded'))
        elif p == pid('play', 'clientbound', 'keep_alive'): send(pid('play', 'serverbound', 'keep_alive'), d)
        elif p == pid('play', 'clientbound', 'ping'): send(pid('play', 'serverbound', 'pong'), d)
        elif p == pid('play', 'clientbound', 'player_position'):
            # 26.3: id, position, delta, yRot, xRot, flags; the reply echoes id, position and rotation
            tid, i = read_varint(d); x, y, z = struct.unpack('>ddd', d[i:i + 24]); yr, xr = struct.unpack('>ff', d[i + 48:i + 56])
            send(pid('play', 'serverbound', 'accept_teleportation'), varint(tid) + struct.pack('>dddff', x, y, z, yr, xr))
        elif p == pid('play', 'clientbound', 'chunk_batch_finished'): send(pid('play', 'serverbound', 'chunk_batch_received'), struct.pack('>f', 20.0))
        elif p == pid('play', 'clientbound', 'disconnect'): raise SystemExit('kicked: ' + d[:200].decode(errors='replace'))
        if time.time() - last_use > 1.0:  # use the main-hand item (an empty map turns into a filled one)
            seq += 1; last_use = time.time()
            send(pid('play', 'serverbound', 'use_item'), varint(0) + varint(seq) + struct.pack('>ff', 0.0, 90.0))
