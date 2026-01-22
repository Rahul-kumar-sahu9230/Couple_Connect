/**
 * Custom Node.js server with Socket.IO integration for Next.js
 * Run this with: node server.js
 */

const { createServer } = require("http");
const { Server } = require("socket.io");
const next = require("next");
const path = require("path");

const dev = process.env.NODE_ENV !== "production";
const app = next({ dev, dir: path.join(__dirname) });
const handle = app.getRequestHandler();

/**
 * Generate a random 6-character alphanumeric code (A-Z, 0-9)
 */
function generateCode() {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

/**
 * roomCode -> socketId who currently owns screen sharing
 */
const screenOwner = {};

/**
 * activeRooms stores room metadata
 * roomCode -> { createdAt: timestamp, users: [socketId1, socketId2, ...] }
 */
const activeRooms = {};

app.prepare().then(() => {
  const httpServer = createServer((req, res) => {
    // Handle code generation endpoint
    if (req.url === "/api/generate-code" && req.method === "GET") {
      const code = generateCode();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code }));
      return;
    }
    handle(req, res);
  });

  const io = new Server(httpServer, {
    cors: {
      origin: "*",
      methods: ["GET", "POST"],
    },
  });

  io.on("connection", (socket) => {
    // User connected: socket.id

    /* ================= CREATE OR JOIN ROOM (PAIRING CODE) ================= */
    socket.on("join-room", (code, callback) => {
      if (!code || typeof code !== "string") {
        callback({ ok: false, message: "Invalid code" });
        return;
      }

      const roomCode = code.trim().toUpperCase();

      // Validate code format (6 alphanumeric)
      if (!/^[A-Z0-9]{6}$/.test(roomCode)) {
        callback({ ok: false, message: "Invalid code format" });
        return;
      }

      const room = io.sockets.adapter.rooms.get(roomCode);
      const size = room ? room.size : 0;

      if (size >= 2) {
        callback({ ok: false, message: "Room is full - someone already joined this code" });
        return;
      }

      socket.join(roomCode);
      socket.data.roomCode = roomCode;
      socket.data.joinedAt = Date.now();

      // Initialize room tracking
      if (!(roomCode in screenOwner)) {
        screenOwner[roomCode] = null;
      }

      if (!(roomCode in activeRooms)) {
        activeRooms[roomCode] = { createdAt: Date.now(), users: [] };
      }

      activeRooms[roomCode].users.push(socket.id);

      const newSize = io.sockets.adapter.rooms.get(roomCode)?.size || 0;

      callback({ 
        ok: true, 
        message: "Joined successfully",
        roomCode: roomCode,
        partnersCount: newSize - 1 // Exclude self
      });

      // Notify the other user (if exists)
      socket.to(roomCode).emit("partner-joined", { 
        socketId: socket.id,
        timestamp: Date.now()
      });

      // Notify both users if paired
      if (newSize === 2) {
        io.to(roomCode).emit("paired", {
          roomCode,
          message: "Both users are now paired! You can start your call and share screen."
        });
      }

      // User joined room: socket.id, roomCode, newSize
    });

    /* ================= WEBRTC SIGNALING (ROOM SCOPED) ================= */
    socket.on("offer", (data) => {
      const roomCode = socket.data.roomCode;
      if (!roomCode) return;
      socket.to(roomCode).emit("offer", data);
    });

    socket.on("answer", (data) => {
      const roomCode = socket.data.roomCode;
      if (!roomCode) return;
      socket.to(roomCode).emit("answer", data);
    });

    socket.on("ice", (data) => {
      const roomCode = socket.data.roomCode;
      if (!roomCode) return;
      socket.to(roomCode).emit("ice", data);
    });

    /* ================= CHAT ================= */
    socket.on("chat", (msg) => {
      const roomCode = socket.data.roomCode;
      if (!roomCode) return;
      socket.to(roomCode).emit("chat", msg);
    });

    /* ================= SCREEN SHARE LOCK ================= */
    socket.on("request-screen", () => {
      const roomCode = socket.data.roomCode;
      if (!roomCode) return;

      if (!screenOwner[roomCode]) {
        screenOwner[roomCode] = socket.id;
        socket.emit("screen-approved");
        socket.to(roomCode).emit("partner-sharing");
        // Screen sharing approved for socket.id in roomCode
      } else {
        socket.emit("screen-denied");
      }
    });

    socket.on("stop-screen", () => {
      const roomCode = socket.data.roomCode;
      if (!roomCode) return;

      if (screenOwner[roomCode] === socket.id) {
        screenOwner[roomCode] = null;
        socket.to(roomCode).emit("screen-stopped");
        // Screen sharing stopped in roomCode
      }
    });

    /* ================= DISCONNECT CLEANUP ================= */
    socket.on("disconnect", () => {
      const roomCode = socket.data.roomCode;

      if (roomCode) {
        // Clean screen sharing state
        if (screenOwner[roomCode] === socket.id) {
          screenOwner[roomCode] = null;
          socket.to(roomCode).emit("screen-stopped");
          socket.to(roomCode).emit("partner-left");
        }

        // Remove user from active rooms tracking
        if (roomCode in activeRooms) {
          activeRooms[roomCode].users = activeRooms[roomCode].users.filter(
            (id) => id !== socket.id
          );

          // Notify partner if anyone else is in room
          socket.to(roomCode).emit("partner-left");
        }

        // Clean empty rooms
        const room = io.sockets.adapter.rooms.get(roomCode);
        if (!room || room.size === 0) {
          delete screenOwner[roomCode];
          delete activeRooms[roomCode];
          // Cleaned up empty room: roomCode
        }
      }

      // User disconnected: socket.id
    });
  });

  const PORT = process.env.PORT || 3000;
  httpServer.listen(PORT, () => {
    const os = require('os');
    const ifaces = os.networkInterfaces();
    let lan = null;
    for (const name of Object.keys(ifaces)) {
      for (const iface of ifaces[name]) {
        if (iface.family === 'IPv4' && !iface.internal) {
          lan = iface.address;
          break;
        }
      }
      if (lan) break;
    }
    // Server running on localhost and LAN
    console.info(`🚀 Server running on http://localhost:${PORT}`);
    if (lan) {
      console.info(`🌐 LAN:   http://${lan}:${PORT}`);
      console.info('Open this address on your phone/tablet (same Wi-Fi) to test with multiple devices.');
    }
  });
});
