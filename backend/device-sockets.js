'use strict';

/**
 * Live connections of a device after its secret changed.
 *
 * Closing the transport, rather than sending a socket.io "disconnect", makes every
 * client reconnect by itself, and the handshake then checks the current secret.
 */
function endConnection(socket) {
    socket.leave(`device:${socket.deviceId}`); // nothing more arrives while the transport closes
    socket.conn.close();
}

/** Drop all live connections of the device so that they authenticate again. */
function reauthenticate(io, deviceId) {
    let ended = 0;
    for (const socket of io.sockets.sockets.values()) {
        if (socket.deviceId !== deviceId) continue;
        endConnection(socket);
        ended += 1;
    }
    return ended;
}

/** A connection made with the previous secret lasts no longer than its grace period. */
function endOnTime(socket, now = Date.now()) {
    if (!socket.endsAt) return;
    const timer = setTimeout(() => endConnection(socket), Math.max(0, socket.endsAt - now));
    if (timer.unref) timer.unref();
    socket.on('disconnect', () => clearTimeout(timer));
}

module.exports = { reauthenticate, endOnTime };
