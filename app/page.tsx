"use client";

import { useEffect, useRef, useState } from "react";
import io from "socket.io-client";
import "./globals.css";

// Allow user to specify server address for socket.io connection
let socketServer = "";
if (typeof window !== "undefined") {
  // Try to use window.location.origin (works for LAN IP and deployed)
  socketServer = window.location.origin;
  // Optionally, allow override via ?server=... in URL
  const params = new URLSearchParams(window.location.search);
  if (params.get("server")) {
    socketServer = params.get("server")!;
  }
}
const socket = io(socketServer, { transports: ["websocket"] }); // single socket instance

export default function Home() {
  /* ---------------- Pairing State ---------------- */
  const [mode, setMode] = useState<"select" | "create" | "join">("select"); // select mode first
  const [code, setCode] = useState("");
  const [myCode, setMyCode] = useState("");
  const [paired, setPaired] = useState(false);
  const [partnerConnected, setPartnerConnected] = useState(false);
  const [pairingMessage, setPairingMessage] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  /* Generate a new pairing code */
  const generateNewCode = async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/generate-code");
      const data = await res.json();
      const generatedCode = data.code;

      // Join the room with the generated code
      socket.emit("join-room", generatedCode, (res: any) => {
        setLoading(false);
        if (res.ok) {
          setMyCode(res.roomCode);
          setCode(res.roomCode);
          setMode("create");
          // User has joined, but waiting for partner
          setPaired(false);
        } else {
          setError(res.message || "Failed to create room");
        }
      });
    } catch (err) {
      setLoading(false);
      setError("Failed to generate code");
    }
  };

  /* Join with code */
  const joinWithCode = () => {
    if (!code.trim()) {
      setError("Please enter a code");
      return;
    }
    setError("");
    setLoading(true);
    socket.emit("join-room", code.trim(), (res: any) => {
      setLoading(false);
      if (res.ok) {
        setMyCode(res.roomCode);
        setPaired(true);
        setMode("join");
      } else {
        setError(res.message || "Failed to join");
      }
    });
  };

  /* Copy code to clipboard */
  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
  };

  /* ---------------- Video refs ---------------- */
  const localVideo = useRef<HTMLVideoElement>(null);
  const remoteVideo = useRef<HTMLVideoElement>(null);

  /* ---------------- WebRTC ---------------- */
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const videoSenderRef = useRef<RTCRtpSender | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);

  /* ---------------- UI State ---------------- */
  const [swapped, setSwapped] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [msg, setMsg] = useState("");
  const [chat, setChat] = useState<string[]>([]);

  /* ---------------- Init WebRTC + Socket ---------------- */
  useEffect(() => {
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
    });

    pcRef.current = pc;

    pc.onicecandidate = (e) => {
      if (e.candidate) socket.emit("ice", e.candidate);
    };

    pc.ontrack = (e) => {
      if (remoteVideo.current) {
        remoteVideo.current.srcObject = e.streams[0];
      }
    };

    /* ---- Socket listeners ---- */
    socket.on("offer", async (offer) => {
      await pc.setRemoteDescription(offer);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socket.emit("answer", answer);
    });

    socket.on("answer", async (answer) => {
      await pc.setRemoteDescription(answer);
    });

    socket.on("ice", async (candidate) => {
      try {
        await pc.addIceCandidate(candidate);
      } catch { }
    });

    socket.on("chat", (message) => {
      setChat((prev) => [...prev, "Partner: " + message]);
    });

    socket.on("partner-joined", (data) => {
      console.log("Partner joined:", data);
      setPartnerConnected(true);
    });

    socket.on("paired", (data) => {
      setPartnerConnected(true);
      setPaired(true);
      setPairingMessage(data.message || "You are now paired! Start your video call or share your screen.");
      // Optionally, show a modal or toast for confirmation
      setTimeout(() => setPairingMessage(""), 4000);
    });

    socket.on("partner-left", () => {
      console.log("Partner left or disconnected");
      setPartnerConnected(false);
      setPairingMessage("Partner disconnected.");
      setTimeout(() => setPairingMessage(""), 3000);
    });

    socket.on("disconnect", () => {
      console.log("Socket disconnected");
      setPaired(false);
      setPartnerConnected(false);
      setPairingMessage("Disconnected from server.");
      setTimeout(() => setPairingMessage(""), 3000);
    });

    return () => {
      socket.off("offer");
      socket.off("answer");
      socket.off("ice");
      socket.off("chat");
      socket.off("partner-joined");
      socket.off("partner-left");
      socket.off("disconnect");
      pc.close();
    };
  }, []);

  /* ---------------- Start Call ---------------- */
  const startCall = async () => {
    if (!paired || !pcRef.current) return;

    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: 1280, height: 720 },
      audio: true,
    });

    localStreamRef.current = stream;

    stream.getTracks().forEach((track) => {
      const sender = pcRef.current!.addTrack(track, stream);
      if (track.kind === "video") {
        videoSenderRef.current = sender;
      }
    });

    if (localVideo.current) {
      localVideo.current.srcObject = stream;
    }

    const offer = await pcRef.current.createOffer();
    await pcRef.current.setLocalDescription(offer);
    socket.emit("offer", offer);
  };

  /* ---------------- Screen Share (video + audio) ---------------- */
  const shareScreen = async () => {
    if (!paired || !videoSenderRef.current) return;

    socket.emit("request-screen");

    socket.once("screen-approved", async () => {
      const screenStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true, // tab/system audio (browser controlled)
      });

      const screenVideoTrack = screenStream.getVideoTracks()[0];
      await videoSenderRef.current!.replaceTrack(screenVideoTrack);

      if (localVideo.current) {
        localVideo.current.srcObject = screenStream;
      }

      // optional screen audio
      const screenAudio = screenStream.getAudioTracks();
      if (screenAudio.length > 0 && pcRef.current) {
        pcRef.current.addTrack(screenAudio[0], screenStream);
      }

      screenVideoTrack.onended = async () => {
        const camTrack = localStreamRef.current?.getVideoTracks()[0];
        if (camTrack) {
          await videoSenderRef.current!.replaceTrack(camTrack);
          if (localVideo.current) {
            localVideo.current.srcObject = localStreamRef.current!;
          }
        }
        socket.emit("stop-screen");
      };
    });
  };

  /* ---------------- Chat ---------------- */
  const sendMessage = () => {
    if (!msg.trim()) return;
    socket.emit("chat", msg);
    setChat((prev) => [...prev, "Me: " + msg]);
    setMsg("");
  };

  /* ======================= UI ======================= */
  return (
    <div className="app">
      {!paired && (
        <div style={{ padding: "40px 20px", textAlign: "center", maxWidth: "500px", margin: "0 auto", marginTop: "60px" }}>
          {mode === "select" && (
            <>
              <h1>👥 CoupleConnect</h1>
              <p style={{ color: "#666", marginBottom: "30px" }}>Connect with your partner using a unique code</p>

              <button
                onClick={generateNewCode}
                disabled={loading}
                style={{
                  padding: "12px 24px",
                  fontSize: "16px",
                  marginBottom: "15px",
                  width: "100%",
                  backgroundColor: "#4CAF50",
                  color: "white",
                  border: "none",
                  borderRadius: "6px",
                  cursor: loading ? "not-allowed" : "pointer"
                }}
              >
                {loading ? "Generating..." : "✨ Create New Code"}
              </button>

              <p style={{ color: "#999", margin: "20px 0" }}>OR</p>

              <button
                onClick={() => setMode("join")}
                style={{
                  padding: "12px 24px",
                  fontSize: "16px",
                  width: "100%",
                  backgroundColor: "#2196F3",
                  color: "white",
                  border: "none",
                  borderRadius: "6px",
                  cursor: "pointer"
                }}
              >
                🔗 Join with Code
              </button>
            </>
          )}

          {mode === "create" && (
            <>
              <h2>Your Pairing Code</h2>
              <p style={{ color: "#666", marginBottom: "20px" }}>Share this code with your partner</p>

              <div style={{
                backgroundColor: "#f5f5f5",
                padding: "20px",
                borderRadius: "8px",
                marginBottom: "20px",
                border: "2px solid #4CAF50"
              }}>
                <div style={{ fontSize: "36px", fontWeight: "bold", letterSpacing: "4px", color: "#4CAF50", fontFamily: "monospace" }}>
                  {myCode}
                </div>
                <p style={{ color: "#999", marginTop: "10px", fontSize: "12px" }}>Waiting for partner...</p>
              </div>

              <button
                onClick={() => copyToClipboard(myCode)}
                style={{
                  padding: "10px 20px",
                  fontSize: "14px",
                  width: "100%",
                  backgroundColor: "#FF9800",
                  color: "white",
                  border: "none",
                  borderRadius: "6px",
                  cursor: "pointer",
                  marginBottom: "10px"
                }}
              >
                📋 Copy Code
              </button>

              <button
                onClick={() => { setMode("select"); setMyCode(""); setCode(""); }}
                style={{
                  padding: "10px 20px",
                  fontSize: "14px",
                  width: "100%",
                  backgroundColor: "#999",
                  color: "white",
                  border: "none",
                  borderRadius: "6px",
                  cursor: "pointer"
                }}
              >
                Back
              </button>
            </>
          )}

          {mode === "join" && (
            <>
              <h2>Enter Partner's Code</h2>
              <input
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder="XXXXXX"
                maxLength={6}
                style={{
                  padding: "12px",
                  fontSize: "18px",
                  width: "100%",
                  letterSpacing: "2px",
                  fontWeight: "bold",
                  textAlign: "center",
                  borderRadius: "6px",
                  border: "2px solid #2196F3",
                  marginBottom: "20px",
                  fontFamily: "monospace"
                }}
              />
              <button
                onClick={joinWithCode}
                disabled={loading || !code.trim()}
                style={{
                  padding: "12px 24px",
                  fontSize: "16px",
                  width: "100%",
                  backgroundColor: "#2196F3",
                  color: "white",
                  border: "none",
                  borderRadius: "6px",
                  cursor: loading || !code.trim() ? "not-allowed" : "pointer",
                  marginBottom: "10px",
                  opacity: loading || !code.trim() ? 0.6 : 1
                }}
              >
                {loading ? "Joining..." : "Join"}
              </button>
              <button
                onClick={() => { setMode("select"); setCode(""); setError(""); }}
                style={{
                  padding: "12px 24px",
                  fontSize: "16px",
                  width: "100%",
                  backgroundColor: "#999",
                  color: "white",
                  border: "none",
                  borderRadius: "6px",
                  cursor: "pointer"
                }}
              >
                Back
              </button>
              {error && <p style={{ color: "red", marginTop: "15px", fontWeight: "bold" }}>⚠️ {error}</p>}
            </>
          )}
        </div>
      )}

      {paired && (
        <>
          <div style={{ padding: "10px 20px", backgroundColor: "#f5f5f5", display: "flex", justifyContent: "space-between", alignItems: "center", position: "relative" }}>
            <span style={{ fontSize: "14px" }}>Code: <strong style={{ fontFamily: "monospace", color: "#4CAF50" }}>{myCode}</strong></span>
            <span style={{ fontSize: "12px", color: partnerConnected ? "#4CAF50" : "#999" }}>
              {partnerConnected ? "✅ Partner Connected" : "⏳ Waiting for partner..."}
            </span>
            {pairingMessage && (
              <div style={{
                position: "absolute",
                left: 0,
                right: 0,
                top: "100%",
                margin: "10px auto",
                textAlign: "center",
                color: "#2196F3",
                fontWeight: "bold",
                fontSize: "16px",
                background: "#e3f2fd",
                borderRadius: "8px",
                padding: "8px 0"
              }}>{pairingMessage}</div>
            )}
          </div>

          <div className="video-area">
            <div className="main-video">
              <video
                ref={swapped ? localVideo : remoteVideo}
                autoPlay
                playsInline
              />
            </div>

            <div className="pip-video" onClick={() => setSwapped(!swapped)}>
              <video
                ref={swapped ? remoteVideo : localVideo}
                autoPlay
                muted
                playsInline
              />
            </div>
          </div>

          <div className="controls">
            <button onClick={startCall} disabled={!partnerConnected}>Start Call</button>
            <button onClick={shareScreen} disabled={!partnerConnected}>Share Screen</button>
            <button onClick={() => setChatOpen(!chatOpen)}>Chat</button>
          </div>

          <div className={`chat ${chatOpen ? "open" : ""}`}>
            <div className="chat-messages">
              {chat.map((c, i) => (
                <div key={i}>{c}</div>
              ))}
            </div>

            <div className="chat-input">
              <input
                value={msg}
                onChange={(e) => setMsg(e.target.value)}
                placeholder="Type..."
              />
              <button onClick={sendMessage} disabled={!partnerConnected}>Send</button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
