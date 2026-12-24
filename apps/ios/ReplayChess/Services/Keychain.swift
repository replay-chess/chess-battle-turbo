import Foundation
import Security

/// Small values that outlive a reinstall and never leave this device.
enum Keychain {
    static func string(_ account: String, service: String) -> String? {
        var query = item(account, service)
        query[kSecReturnData] = true
        var found: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    @discardableResult static func set(_ value: String, _ account: String, service: String) -> Bool {
        SecItemDelete(item(account, service) as CFDictionary)
        var new = item(account, service)
        new[kSecValueData] = Data(value.utf8)
        new[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(new as CFDictionary, nil) == errSecSuccess
    }

    private static func item(_ account: String, _ service: String) -> [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: account]
    }
}
