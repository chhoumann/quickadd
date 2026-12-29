import XCTest

final class SafariTouchUITests: XCTestCase {
    func testSafariTouchFixtures() {
        let endpoint = "__ENDPOINT__"

        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        safari.terminate()
        safari.launch()

        for fixture in ["mutant", "original"] {
            guard let url = URL(string: "http://\(endpoint)/\(fixture)") else {
                XCTFail("Invalid fixture URL")
                return
            }
            let host = XCUIApplication(bundleIdentifier: "com.christian.quickadd.safaritouch.host")
            host.launchArguments = ["--url", url.absoluteString]
            host.launch()
            safari.activate()

            let button = safari.webViews.buttons["Add choice"]
            XCTAssertTrue(button.waitForExistence(timeout: 20), "Safari fixture did not load")
            button.tap()
            host.terminate()
        }
    }
}
