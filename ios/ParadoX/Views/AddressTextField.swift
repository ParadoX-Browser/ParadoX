import SwiftUI
import UIKit

/// アドレス／検索欄です。ダブルタップで全選択できるよう
/// UITextField を直接ラップします（SwiftUI の TextField では
/// ダブルタップ時の単語選択を全選択に差し替えられません）。
/// 非編集中はページタイトルだけが渡ってくるので1行で切り捨て表示し、
/// 編集に入った瞬間にURLへ差し替えて全選択します。
struct AddressTextField: UIViewRepresentable {
    @Binding var text: String
    @Binding var isFocused: Bool
    var placeholder: String
    var onSubmit: () -> Void

    func makeUIView(context: Context) -> UITextField {
        let field = UITextField()
        field.delegate = context.coordinator
        field.placeholder = placeholder
        field.keyboardType = .webSearch
        field.returnKeyType = .go
        field.autocorrectionType = .no
        field.autocapitalizationType = .none
        field.spellCheckingType = .no
        field.font = .systemFont(ofSize: 16)
        // タイトル表示が長くても1行で末尾を切り捨てます。
        field.defaultTextAttributes[.paragraphStyle] = {
            let style = NSMutableParagraphStyle()
            style.lineBreakMode = .byTruncatingTail
            return style
        }()
        field.textColor = .black
        // 白いカプセル地のため、ダーク外観でも薄くならないよう固定します。
        field.attributedPlaceholder = NSAttributedString(
            string: placeholder,
            attributes: [.foregroundColor: UIColor.black.withAlphaComponent(0.55)])
        field.tintColor = .systemBlue
        field.setContentHuggingPriority(.defaultLow, for: .horizontal)
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        field.addTarget(context.coordinator,
                        action: #selector(Coordinator.editingChanged(_:)),
                        for: .editingChanged)

        let doubleTap = UITapGestureRecognizer(
            target: context.coordinator,
            action: #selector(Coordinator.doubleTapped(_:)))
        doubleTap.numberOfTapsRequired = 2
        doubleTap.delegate = context.coordinator
        field.addGestureRecognizer(doubleTap)
        return field
    }

    func updateUIView(_ field: UITextField, context: Context) {
        context.coordinator.parent = self
        // プレースホルダーは白いカプセル地で読める濃さに固定します
        // （外観依存の既定色だと白地に白で見えなくなります）。
        if field.attributedPlaceholder?.string != placeholder {
            field.attributedPlaceholder = NSAttributedString(
                string: placeholder,
                attributes: [.foregroundColor:
                                UIColor.black.withAlphaComponent(0.55)])
        }
        // 編集中に外部から text を書き戻すと選択範囲が壊れるため、
        // 値が実際に違うときだけ反映します。
        if field.text != text {
            field.text = text
        }
        if isFocused, !context.coordinator.wasFocused {
            // 編集に入った瞬間です。タイトル表示からURLへ差し替わった
            // 文字列を全選択して、そのまま打ち直せるようにします。
            context.coordinator.wasFocused = true
            if !field.isFirstResponder {
                field.becomeFirstResponder()
            }
            DispatchQueue.main.async {
                if field.isFirstResponder {
                    field.selectAll(nil)
                }
            }
        } else if !isFocused {
            context.coordinator.wasFocused = false
            if field.isFirstResponder {
                field.resignFirstResponder()
            }
        }
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    final class Coordinator: NSObject, UITextFieldDelegate, UIGestureRecognizerDelegate {
        var parent: AddressTextField
        /// 前回の更新時点で編集中だったかどうか（編集開始の検知用）。
        var wasFocused = false

        init(parent: AddressTextField) {
            self.parent = parent
        }

        @objc func editingChanged(_ field: UITextField) {
            parent.text = field.text ?? ""
        }

        @objc func doubleTapped(_ recognizer: UITapGestureRecognizer) {
            guard let field = recognizer.view as? UITextField else { return }
            if !field.isFirstResponder {
                field.becomeFirstResponder()
            }
            // 標準の単語選択より後に全選択を効かせます。
            DispatchQueue.main.async {
                field.selectAll(nil)
            }
        }

        // 標準の編集ジェスチャと競合させず、両方を認識させます。
        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
        ) -> Bool {
            true
        }

        func textFieldDidBeginEditing(_ textField: UITextField) {
            if !parent.isFocused {
                parent.isFocused = true
            }
        }

        func textFieldDidEndEditing(_ textField: UITextField) {
            if parent.isFocused {
                parent.isFocused = false
            }
        }

        func textFieldShouldReturn(_ textField: UITextField) -> Bool {
            parent.onSubmit()
            return true
        }
    }
}
