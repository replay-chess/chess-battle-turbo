import SwiftUI

/// A label, a control, and a hint or an error below it (`05` §10 "Field").
public struct RCField<Control: View>: View {
    private let label: String?
    private let hint: String?
    private let error: String?
    private let control: Control

    public init(_ label: String? = nil, hint: String? = nil, error: String? = nil, @ViewBuilder control: () -> Control) {
        self.label = label
        self.hint = hint
        self.error = error
        self.control = control()
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.fieldGap) {
            if let label {
                Text(verbatim: label).rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text).accessibilityHidden(true)
            }
            control
                .environment(\.rcFieldIsInvalid, error != nil)
                .modifier(Spoken(label: label, hint: error ?? hint))
            if let error {
                HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s6) {
                    RCIcon.fieldError.scaled(size: 14).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2.5 }
                    Text(verbatim: error).rcTextStyle(RCType.ui)
                }
                .foregroundStyle(RCColor.bad)
                .accessibilityElement(children: .combine)
            } else if let hint {
                Text(verbatim: hint).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft).accessibilityHidden(true)
            }
        }
        .onChange(of: error) { if let error { AccessibilityNotification.Announcement(error).post() } }
    }
}

/// The words for VoiceOver; a control without a label keeps its own.
private struct Spoken: ViewModifier {
    let label: String?
    let hint: String?

    func body(content: Content) -> some View {
        if let label {
            content.accessibilityLabel(label).accessibilityHint(hint ?? "")
        } else {
            content.accessibilityHint(hint ?? "")
        }
    }
}

private struct FieldIsInvalidKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    /// Set by `RCField` when it shows an error.
    var rcFieldIsInvalid: Bool {
        get { self[FieldIsInvalidKey.self] }
        set { self[FieldIsInvalidKey.self] = newValue }
    }
}

/// The box around anything that takes text: 1 `borderInput`, 2 `text` with focus, 2 `bad` when wrong.
struct RCInputBox: ViewModifier {
    let isFocused: Bool
    var minHeight: CGFloat = RCSize.input
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.rcFieldIsInvalid) private var isInvalid

    func body(content: Content) -> some View {
        content
            .frame(maxWidth: .infinity, minHeight: minHeight)
            .background(isEnabled ? RCColor.surface : RCColor.fill, ignoresSafeAreaEdges: [])
            .overlay {
                Rectangle().strokeBorder(
                    isInvalid ? RCColor.bad : isFocused ? RCColor.focusRing : isEnabled ? RCColor.borderInput : RCColor.border,
                    lineWidth: isInvalid || isFocused ? RCStroke.focus : RCStroke.hairline)
            }
            .contentShape(.rect)
    }
}

/// One line of text, 44 high (48 in the sign-in forms).
public struct RCTextField: View {
    private let prompt: String
    @Binding private var text: String
    private let icon: RCIcon?
    private let isSecret: Bool
    private let isLarge: Bool
    private let showsClear: Bool
    @State private var isRevealed = false
    @FocusState private var isFocused: Bool
    @Environment(\.isEnabled) private var isEnabled

    /// `isSecret`: a password with an eye button. Keyboard, content type and submit label are set from outside with the usual
    /// modifiers.
    public init(
        _ prompt: String, text: Binding<String>, icon: RCIcon? = nil, isSecret: Bool = false, isLarge: Bool = false,
        showsClear: Bool = false
    ) {
        self.prompt = prompt
        _text = text
        self.icon = icon
        self.isSecret = isSecret
        self.isLarge = isLarge
        self.showsClear = showsClear
    }

    public var body: some View {
        HStack(spacing: RCSpacing.s8) {
            if let icon { icon.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.textSoft) }
            Group {
                if isSecret, !isRevealed {
                    SecureField("", text: $text, prompt: promptText)
                } else {
                    TextField("", text: $text, prompt: promptText)
                }
            }
            .textFieldStyle(.plain)
            .font(RCType.input.font)
            .foregroundStyle(isEnabled ? RCColor.text : RCColor.textDisabled)
            .tint(RCColor.accent)
            .focused($isFocused)
            // The label of the field would also name the button, so for VoiceOver the button is an action of the field.
            .accessibilityActions {
                if isSecret {
                    Button(revealTitle, action: reveal)
                } else if showsClear, !text.isEmpty {
                    Button("Clear", action: clear)
                }
            }
            if isSecret {
                RCIconButton(isRevealed ? .hidePassword : .showPassword, label: revealTitle, kind: .ghost, action: reveal)
                    .padding(.trailing, -RCSpacing.inputPadding)
                    .accessibilityHidden(true)
            } else if showsClear, !text.isEmpty {
                RCIconButton(.close, label: "Clear", kind: .ghost, action: clear)
                    .padding(.trailing, -RCSpacing.inputPadding)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, RCSpacing.inputPadding)
        .modifier(RCInputBox(isFocused: isFocused, minHeight: isLarge ? RCSize.inputAuth : RCSize.input))
        .onTapGesture { isFocused = true }
    }

    private var revealTitle: String { isRevealed ? "Hide password" : "Show password" }

    private func reveal() {
        isRevealed.toggle()
        isFocused = true
    }

    private func clear() {
        text = ""
        isFocused = true
    }

    private var promptText: Text { Text(verbatim: prompt).foregroundStyle(RCColor.textSecondary) }
}

/// A search with a glass and an X.
public struct RCSearchField: View {
    private let prompt: String
    @Binding private var text: String

    public init(_ prompt: String, text: Binding<String>) {
        self.prompt = prompt
        _text = text
    }

    public var body: some View {
        RCTextField(prompt, text: $text, icon: .search, showsClear: true)
            .autocorrectionDisabled()
            .submitLabel(.search)
            .accessibilityLabel(prompt)
            .accessibilityAddTraits(.isSearchField)
            #if os(iOS)
            .textInputAutocapitalization(.never)
            #endif
    }
}

/// Several lines: grows from 48 to 108 and scrolls then. The chat composer and the report form.
public struct RCTextArea: View {
    private let prompt: String
    @Binding private var text: String
    private let limit: Int?
    @FocusState private var isFocused: Bool
    @State private var promptHeight: CGFloat = 0

    /// `limit`: the longest text; what is typed after it is dropped.
    public init(_ prompt: String, text: Binding<String>, limit: Int? = nil) {
        self.prompt = prompt
        _text = text
        self.limit = limit
    }

    public var body: some View {
        TextField("", text: $text, axis: .vertical)
            .textFieldStyle(.plain)
            .font(RCType.input.font)
            .foregroundStyle(RCColor.text)
            .tint(RCColor.accent)
            .lineLimit(1...4)
            .focused($isFocused)
            .accessibilityLabel(prompt)
            .background(alignment: .topLeading) {
                // Its own text: the system's prompt has one line and is cut in large text.
                Text(verbatim: prompt).font(RCType.input.font).foregroundStyle(RCColor.textSecondary).fixedSize(horizontal: false, vertical: true)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { promptHeight = $0 }
                    .opacity(text.isEmpty ? 1 : 0)
                    .accessibilityHidden(true)
            }
            .frame(minHeight: text.isEmpty ? promptHeight : 0, alignment: .topLeading)
            .padding(.horizontal, RCSpacing.inputPadding)
            .padding(.vertical, RCSpacing.s12)
            .modifier(RCInputBox(isFocused: isFocused, minHeight: RCSize.buttonLarge))
            .onTapGesture { isFocused = true }
            .onChange(of: text) { if let limit, text.count > limit { text = String(text.prefix(limit)) } }
    }
}

/// The six boxes of a sign-in code, over one hidden field, so that autofill and paste work.
public struct RCCodeField: View {
    @Binding private var code: String
    private let length: Int
    private let takesFocus: Bool
    private let onComplete: @MainActor (String) -> Void
    @FocusState private var isFocused: Bool
    @Environment(\.rcFieldIsInvalid) private var isInvalid
    @Environment(\.isEnabled) private var isEnabled

    /// `takesFocus`: the keyboard opens with the screen.
    public init(code: Binding<String>, length: Int = 6, takesFocus: Bool = true, onComplete: @escaping @MainActor (String) -> Void) {
        _code = code
        self.length = length
        self.takesFocus = takesFocus
        self.onComplete = onComplete
    }

    public var body: some View {
        ZStack {
            TextField("", text: $code)
                .textFieldStyle(.plain)
                .focused($isFocused)
                .foregroundStyle(.clear)
                .tint(.clear)
                #if os(iOS)
                .keyboardType(.numberPad)
                .textContentType(.oneTimeCode)
                #endif
                .accessibilityLabel("Code, \(length) digits")
                .frame(maxWidth: .infinity, minHeight: RCSize.codeBox)
            HStack(spacing: RCSpacing.s8) {
                ForEach(0..<length, id: \.self) { box($0) }
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
        .contentShape(.rect)
        .onTapGesture { isFocused = true }
        .onAppear { if takesFocus { isFocused = true } }
        .onChange(of: code) { old, new in
            let digits = String(new.filter { $0.isASCII && $0.isNumber }.prefix(length))
            if digits != new { code = digits }
            if digits.count == length, digits != old { onComplete(digits) }
        }
    }

    private func box(_ i: Int) -> some View {
        let digits = Array(code)
        let isNext = isFocused && i == min(digits.count, length - 1)
        return Text(verbatim: i < digits.count ? String(digits[i]) : " ")
            .rcTextStyle(RCType.codeInput, capped: true)
            .foregroundStyle(isEnabled ? RCColor.text : RCColor.textDisabled)
            .frame(maxWidth: .infinity, minHeight: RCSize.codeBox)
            .background(isEnabled ? RCColor.surface : RCColor.fill, ignoresSafeAreaEdges: [])
            .overlay {
                Rectangle().strokeBorder(
                    isInvalid ? RCColor.bad : isNext ? RCColor.focusRing : RCColor.borderInput,
                    lineWidth: isInvalid || isNext ? RCStroke.focus : RCStroke.hairline)
            }
    }
}

/// Shows the chosen one of many; a tap opens the system's menu.
public struct RCSelect<Option: Hashable>: View {
    private let options: [Option]
    @Binding private var selection: Option
    private let title: (Option) -> String
    @Environment(\.isEnabled) private var isEnabled

    public init(_ options: [Option], selection: Binding<Option>, title: @escaping (Option) -> String) {
        self.options = options
        _selection = selection
        self.title = title
    }

    public var body: some View {
        Menu {
            Picker("", selection: $selection) {
                ForEach(options, id: \.self) { Text(verbatim: title($0)).tag($0) }
            }
            .pickerStyle(.inline)
            .labelsHidden()
        } label: {
            HStack(spacing: RCSpacing.s8) {
                Text(verbatim: title(selection)).rcTextStyle(RCType.input).lineLimit(1)
                    .foregroundStyle(isEnabled ? RCColor.text : RCColor.textDisabled)
                Spacer(minLength: 0)
                RCIcon.disclosure.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.textSoft)
            }
            .padding(.horizontal, RCSpacing.inputPadding)
            .modifier(RCInputBox(isFocused: false))
        }
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .accessibilityValue(title(selection))
    }
}
