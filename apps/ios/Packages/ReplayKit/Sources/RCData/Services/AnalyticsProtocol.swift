import Foundation

/// Product analytics and error reports. The Sentry and PostHog SDKs are known to the app target only.
///
/// Analytics is off until the person allows it; error reports without name or email are always on
/// (docs/native/analysis/11 §13). Never put a name, an email, a question to the coach or a share code into a property.
public protocol AnalyticsProtocol: Sendable {
    func capture(_ event: String, _ properties: [String: JSONValue])
    /// A screen came into view. `name` is the route's name, never a path with ids.
    func screen(_ name: String)
    /// The person's `user.ref` after sign-in, nil after sign-out.
    func identify(_ ref: String?)
    /// Applies the person's choice at once; nil = nothing is allowed yet.
    func setConsent(_ consent: DevicePreferences.Consent?)
    /// Reports an unexpected error. `context` says where: "review.load".
    func report(_ error: any Error, context: String)
}

extension AnalyticsProtocol {
    public func capture(_ event: String) { capture(event, [:]) }
}
