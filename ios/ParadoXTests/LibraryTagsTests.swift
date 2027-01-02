import XCTest
@testable import ParadoX

final class LibraryTagsTests: XCTestCase {

    func testAppendsTagsToEmptyMemo() {
        XCTAssertEqual(
            BrowserStore.memoAppendingLibraryTags(
                "", tags: ["風景", "オリジナル"]),
            "#風景 #オリジナル")
    }

    func testAppendsTagsAfterExistingMemo() {
        XCTAssertEqual(
            BrowserStore.memoAppendingLibraryTags(
                "メモ", tags: ["風景"]),
            "メモ\n#風景")
    }

    func testDoesNotDuplicateTagsAlreadyInMemo() {
        // 事前入力済みのメモへ保存時フックが再追記しないこと。
        XCTAssertEqual(
            BrowserStore.memoAppendingLibraryTags(
                "#風景 #オリジナル", tags: ["風景", "オリジナル"]),
            "#風景 #オリジナル")
        XCTAssertEqual(
            BrowserStore.memoAppendingLibraryTags(
                "メモ\n#風景", tags: ["風景", "海"]),
            "メモ\n#風景\n#海")
    }

    func testNoTagsLeavesMemoUntouched() {
        XCTAssertEqual(
            BrowserStore.memoAppendingLibraryTags("メモ", tags: []),
            "メモ")
    }
}
