import Foundation

/** Stand-in for LocalAuthentication. The unlock path does not call evaluatePolicy. */
public enum LAPolicy {
  case deviceOwnerAuthenticationWithBiometrics
}

public final class LAContext {
  public init() {}
  public var localizedReason: String = ""

  public func canEvaluatePolicy(_ policy: LAPolicy, error: inout NSError?) -> Bool {
    _ = policy
    error = nil
    return true
  }

  public func evaluatePolicy(
    _ policy: LAPolicy,
    localizedReason: String,
    reply: @escaping (Bool, Error?) -> Void,
  ) {
    _ = policy
    self.localizedReason = localizedReason
    reply(true, nil)
  }
}
