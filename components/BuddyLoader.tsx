import "./buddy-loader.css";

// The loading screen: our fuzzy orange square buddy. No name, no text.
// Its motion is copied frame by frame from a 60 fps screen recording: rest and blink, look left while it stretches
// into a small hop, look right, look back to the middle, breathe. The eyes are separate pictures on an eyeless body so
// they can look around. Used by app/loading.tsx, the login page while it checks who is signed in, and the PC app start.
export default function BuddyLoader() {
  return (
    <div className="av-bl" role="status" aria-label="Loading">
      <div className="av-bl-body" aria-hidden="true">
        <img src="/buddies/loader-body.webp" alt="" fetchPriority="high" />
        <span className="av-bl-eyes">
          <img src="/buddies/loader-eye.webp" alt="" style={{ left: "28%" }} />
          <img src="/buddies/loader-eye.webp" alt="" style={{ left: "58%" }} />
        </span>
      </div>
    </div>
  );
}
