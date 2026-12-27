import "./buddy-loader.css";
import { buddyImage } from "@/lib/buddy-images";

// The loading screen: our fuzzy orange square buddy. No name, no text.
// Its motion is copied frame by frame from a 60 fps screen recording: rest and blink, look left while it stretches
// into a small hop, look right, look back to the middle, breathe. The eyes are separate pictures on an eyeless body so
// they can look around. Used by app/loading.tsx, the login page while it checks who is signed in, and the PC app start.
export default function BuddyLoader() {
  return (
    <div className="av-bl" role="status" aria-label="Loading">
      <div className="av-bl-body" aria-hidden="true">
        <img src={buddyImage("loader-body")} alt="" fetchPriority="high" />
        <span className="av-bl-eyes">
          <img src={buddyImage("loader-eye")} alt="" style={{ left: "28%" }} />
          <img src={buddyImage("loader-eye")} alt="" style={{ left: "58%" }} />
        </span>
      </div>
    </div>
  );
}
