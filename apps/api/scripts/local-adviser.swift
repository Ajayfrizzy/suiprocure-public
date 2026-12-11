// Build with swiftc -parse-as-library local-adviser.swift -o <binary>.
import Foundation
import FoundationModels
import NaturalLanguage

struct Signal: Decodable {
    let index: Int
    let category: String
    let priority: String
    let kind: String
}

@main
struct LocalAdviser {
    static func main() async throws {
        let input = FileHandle.standardInput.readDataToEndOfFile()
        guard input.count <= 8192 else { exit(64) }
        let signals = try JSONDecoder().decode([Signal].self, from: input)
        guard !signals.isEmpty && signals.count <= 24 else { exit(64) }
        var output: [String: Any]
        if SystemLanguageModel.default.isAvailable {
            let session = LanguageModelSession(instructions: """
                Choose a highest-priority observation. Suggest one concrete review a procurement officer could make.
                Phrase the sentence as an optional next step, starting with "Consider". Never claim evidence is incomplete,
                a review is mandatory, or an action already happened. For eligibility, consider the credential and quote validity. For inspection,
                consider comparing the receipt and inspection evidence. For dispute history, consider the recorded
                case timeline and submissions. Use only the supplied category. Never infer a pattern, cause, fault,
                fraud, physical outcome or legal conclusion. Never instruct signing, payment or a change to an order.
                """)
            let schema = try GenerationSchema(root: DynamicGenerationSchema(name: "Interpretation", properties: [
                .init(name: "index", schema: .init(type: Int.self, guides: [.range(0...signals.count-1)])),
                .init(name: "interpretation", description: "One optional review step starting with Consider", schema: .init(type: String.self))
            ]), dependencies: [])
            let response = try await session.respond(to: String(decoding: input, as: UTF8.self),
                schema: schema, options: GenerationOptions(sampling: .greedy))
            output = ["index": try response.content.value(Int.self, forProperty: "index"),
                      "interpretation": try response.content.value(String.self, forProperty: "interpretation"),
                      "provider": "Apple Foundation Models"]
        } else {
            guard let embedding = NLEmbedding.wordEmbedding(for: .english) else { exit(69) }
            // Semantic retrieval uses the installed pretrained embedding. The prose is authored.
            let themes = [
                ("qualification", "Unresolved eligibility could affect supplier selection."),
                ("inspection", "Inspection differences may require a joint review before acceptance."),
                ("deadline", "Timing differences may affect delivery planning."),
                ("storage", "Evidence availability may affect a reviewer’s ability to substantiate a claim."),
                ("dispute", "An open question about a case may require reviewing the recorded proceedings.")
            ]
            let prioritized = signals.filter { $0.priority == signals.first?.priority }
            var best: (Int, String, Double)?
            for signal in prioritized {
                for word in signal.category.lowercased().split(separator: " ").map(String.init) where embedding.contains(word) {
                    for (theme, text) in themes where embedding.contains(theme) {
                        let distance = embedding.distance(between: word, and: theme)
                        if distance < (best?.2 ?? 2) { best = (signal.index, text, distance) }
                    }
                }
            }
            guard let best, best.2 < 0.8 else { exit(69) }
            output = ["index": best.0, "interpretation": best.1, "provider": "Apple word embedding r\(embedding.revision) · retrieved guidance"]
        }
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: output))
    }
}
