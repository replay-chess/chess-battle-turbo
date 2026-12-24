import CRCEngine
import RCChess

/// What the linked C engine says about itself.
public enum EngineVersion {
    /// "chal-…". It changes whenever the engine can play differently, so the bot strength table must carry the same string.
    public static var current: String { String(cString: rc_engine_version()) }
}
