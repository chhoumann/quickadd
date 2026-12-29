import SwiftUI
import UIKit

@main
struct SafariTouchHostApp: App {
    private let fixtureURL: URL? = {
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: "--url"), arguments.indices.contains(index + 1) else {
            return nil
        }
        return URL(string: arguments[index + 1])
    }()

    var body: some Scene {
        WindowGroup {
            Text("Safari touch gate")
                .onAppear {
                    guard let fixtureURL else { return }
                    UIApplication.shared.open(fixtureURL)
                }
        }
    }
}
