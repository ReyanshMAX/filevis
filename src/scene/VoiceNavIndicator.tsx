interface Props {
  listening: boolean;
  supported: boolean;
}

const PULSE_STYLE = `
@keyframes atlas-voice-pulse {
  0%, 100% { opacity: 1; scale: 1; }
  50%       { opacity: 0.4; scale: 1.35; }
}
`;

export default function VoiceNavIndicator({ listening, supported }: Props) {
  if (!supported) return null;

  return (
    <>
      <style>{PULSE_STYLE}</style>
      <div
        style={{
          position: 'fixed',
          bottom: 24,
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 100,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          fontFamily: 'JetBrains Mono, monospace',
          fontSize: 11,
          color: listening ? '#4CDFE9' : '#4CDFE966',
          pointerEvents: 'none',
          userSelect: 'none',
        }}
      >
        <span
          style={{
            display: 'inline-block',
            width: 8,
            height: 8,
            borderRadius: '50%',
            background: listening ? '#4CDFE9' : '#4CDFE933',
            boxShadow: listening ? '0 0 8px 2px #4CDFE9aa' : 'none',
            animation: listening
              ? 'atlas-voice-pulse 1s ease-in-out infinite'
              : 'none',
            transformOrigin: 'center',
          }}
        />
        <span>{listening ? 'listening...' : 'voice: space'}</span>
      </div>
    </>
  );
}
