import Foundation

/// アドレス欄の入力を URL へ解決します。
/// URL らしくない入力は検索クエリとして扱います。
enum AddressInput {
    static func resolve(_ rawInput: String) -> URL? {
        let input = rawInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !input.isEmpty else { return nil }

        if let url = URL(string: input),
           let scheme = url.scheme?.lowercased(),
           ["http", "https"].contains(scheme),
           url.host != nil {
            return url
        }

        let looksLikeHost = !input.contains(" ")
            && (input.contains(".") || input.hasPrefix("localhost"))
        if looksLikeHost, let url = URL(string: "https://\(input)"), url.host != nil {
            return url
        }

        var components = URLComponents()
        components.scheme = "https"
        components.host = "duckduckgo.com"
        components.path = "/"
        components.queryItems = [URLQueryItem(name: "q", value: input)]
        return components.url
    }
}
