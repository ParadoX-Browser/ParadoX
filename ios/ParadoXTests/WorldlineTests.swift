import XCTest
@testable import ParadoX

final class WorldlineTests: XCTestCase {

    func testBranchIsKeptWhenGoingBackAndOpeningAnotherPage() {
        var tree = WorldlineTree()
        tree.recordNavigation(urlString: "https://example.com/a", title: "A")
        tree.recordNavigation(urlString: "https://example.com/b", title: "B")
        XCTAssertEqual(tree.currentNode?.title, "B")

        let back = tree.goBack()
        XCTAssertEqual(back?.title, "A")

        tree.recordNavigation(urlString: "https://example.com/c", title: "C")
        XCTAssertEqual(tree.currentNode?.title, "C")

        // 元の分岐 B が兄弟として残っていること。
        guard let a = tree.parent(of: tree.currentID!) else {
            return XCTFail("parent missing")
        }
        let siblings = tree.children(of: a.id).map { $0.title }
        XCTAssertEqual(siblings, ["B", "C"])
    }

    func testForwardChoosesMostRecentlyOpenedChild() {
        var tree = WorldlineTree()
        let base = Date(timeIntervalSince1970: 1_700_000_000)
        tree.recordNavigation(urlString: "https://example.com/a", title: "A", now: base)
        tree.recordNavigation(urlString: "https://example.com/b", title: "B",
                              now: base.addingTimeInterval(10))
        _ = tree.goBack(now: base.addingTimeInterval(20))
        tree.recordNavigation(urlString: "https://example.com/c", title: "C",
                              now: base.addingTimeInterval(30))
        _ = tree.goBack(now: base.addingTimeInterval(40))

        // 最後に開かれた子は C なので、進むと C へ行く。
        let forward = tree.goForward(now: base.addingTimeInterval(50))
        XCTAssertEqual(forward?.title, "C")
    }

    func testReloadSameURLDoesNotAddNode() {
        var tree = WorldlineTree()
        tree.recordNavigation(urlString: "https://example.com/a", title: "A")
        tree.recordNavigation(urlString: "https://example.com/a", title: "A2")
        XCTAssertEqual(tree.nodes.count, 1)
        XCTAssertEqual(tree.currentNode?.title, "A2")
    }

    func testPruneExpiredKeepsCurrentPathAndPinned() {
        var tree = WorldlineTree()
        let base = Date(timeIntervalSince1970: 1_700_000_000)
        tree.recordNavigation(urlString: "https://example.com/a", title: "A", now: base)
        tree.recordNavigation(urlString: "https://example.com/b", title: "B", now: base)
        _ = tree.goBack(now: base)
        tree.recordNavigation(urlString: "https://example.com/c", title: "C", now: base)

        // 10 日後: 旧分岐 B は消え、現在地 C と祖先 A は残る。
        tree.pruneExpired(now: base.addingTimeInterval(10 * 24 * 3600))
        let titles = tree.nodes.values.map { $0.title }.sorted()
        XCTAssertEqual(titles, ["A", "C"])
    }

    func testSpliceOutRedirectNode() {
        var tree = WorldlineTree()
        tree.recordNavigation(urlString: "https://example.com/a", title: "A")
        tree.recordNavigation(urlString: "https://example.com/b", title: "B")
        tree.recordNavigation(urlString: "https://example.com/c", title: "C")
        _ = tree.goBack()
        XCTAssertEqual(tree.currentNode?.title, "B")

        // B がリダイレクト専用だった場合、B を抜くと現在地は A、
        // C は A の子として残り、進むと C へ行けること。
        let kids = tree.spliceOutCurrent()
        XCTAssertEqual(kids.map { $0.title }, ["C"])
        XCTAssertEqual(tree.currentNode?.title, "A")
        XCTAssertEqual(tree.nodes.count, 2)
        XCTAssertEqual(tree.goForward()?.title, "C")
    }

    func testTemporaryTabExpiry() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tokyo")!
        let created = calendar.date(from: DateComponents(
            year: 2026, month: 12, day: 31, hour: 23, minute: 0))!

        // 0 日は当日限り（翌 0 時）。
        let sameDay = BrowserTab.expiryDate(from: created, retentionDays: 0, calendar: calendar)
        let expected = calendar.date(from: DateComponents(
            year: 2027, month: 1, day: 1, hour: 0, minute: 0))!
        XCTAssertEqual(sameDay, expected)

        // 3 日はそのまま 3 日後。
        let threeDays = BrowserTab.expiryDate(from: created, retentionDays: 3, calendar: calendar)
        XCTAssertEqual(threeDays, created.addingTimeInterval(3 * 24 * 3600))
    }

    func testAddressInputResolution() {
        XCTAssertEqual(AddressInput.resolve("example.com")?.absoluteString,
                       "https://example.com")
        XCTAssertEqual(AddressInput.resolve("https://example.com/path")?.absoluteString,
                       "https://example.com/path")
        let search = AddressInput.resolve("世界線 ブラウザ")
        XCTAssertEqual(search?.host, "duckduckgo.com")
        XCTAssertNil(AddressInput.resolve("   "))
    }
}
