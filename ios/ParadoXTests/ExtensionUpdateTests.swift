import XCTest
@testable import ParadoX

final class ExtensionUpdateTests: XCTestCase {

    func testCompareVersions() {
        XCTAssertGreaterThan(
            ExtensionStore.compareVersions("1.0.3", "1.0.2"), 0)
        XCTAssertLessThan(
            ExtensionStore.compareVersions("1.0.2", "1.0.3"), 0)
        XCTAssertEqual(
            ExtensionStore.compareVersions("1.0.3", "1.0.3"), 0)
        XCTAssertGreaterThan(
            ExtensionStore.compareVersions("1.10.0", "1.9.9"), 0)
        XCTAssertEqual(
            ExtensionStore.compareVersions("1.0", "1.0.0"), 0)
        XCTAssertLessThan(
            ExtensionStore.compareVersions("", "1.0.0"), 0)
    }

    func testPickIconPrefersLargest() throws {
        let manifest = try ExtensionManifest(data: Data("""
        {"manifest_version":3,"name":"艦ふぃっと","version":"1.0.3",
         "icons":{"16":"icons/icon16.png","128":"icons/icon128.png",
                  "48":"icons/icon48.png"}}
        """.utf8))
        XCTAssertEqual(manifest.icon, "icons/icon128.png")
    }

    func testPickIconFallsBackToDefaultIcon() throws {
        let manifest = try ExtensionManifest(data: Data("""
        {"manifest_version":3,"name":"x","version":"1.0.0",
         "action":{"default_icon":{"32":"icons/icon32.png"}}}
        """.utf8))
        XCTAssertEqual(manifest.icon, "icons/icon32.png")
    }
}
