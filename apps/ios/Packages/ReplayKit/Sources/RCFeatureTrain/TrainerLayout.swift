import RCBoard
import RCData
import RCDesign
import SwiftUI

/// Room for a trainer on this screen (07 §7.1): the board as large as it can be, with a readable sheet under it.
struct TrainerRoom: Equatable {
    var size: CGSize
    /// Two columns: an iPad, an unfolded phone, a phone cannot turn.
    var isWide: Bool { size.width >= 700 }
    /// Under 620 the line under the board goes and the grades come first.
    var isShort: Bool { !isWide && size.height <= 620 }

    /// With one line of small text or two, so that the board stays where it is from one item to the next.
    var status: CGFloat { isShort ? 48 : 62 }

    static let leastSheet: CGFloat = 176

    var board: CGFloat {
        if isWide { return max(220, min(size.height - 88, size.width * 0.56, RCSize.maxBoardPlay)) }
        let above: CGFloat = isShort ? status + RCSpacing.s8 : status + 36
        return max(RCSize.minBoard, min(size.width - 2 * RCSpacing.screenMargin, size.height - above - RCSize.controlBar - Self.leastSheet))
    }
}

/// What the sheet scrolls to by itself.
enum TrainerLayoutMark { case top, grades }

/// Status, board, a line, a sheet that scrolls, a bar. Both trainers have it.
struct TrainerLayout<Status: View, Stage: View, Line: View, Sheet: View, Bar: View>: View {
    @ViewBuilder let status: (TrainerRoom) -> Status
    @ViewBuilder let stage: (TrainerRoom) -> Stage
    @ViewBuilder let line: () -> Line
    @ViewBuilder let sheet: (TrainerRoom) -> Sheet
    @ViewBuilder let bar: () -> Bar
    /// The grades are there: under a long note they come into view by themselves.
    var showsGrades = false
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.rcReduceMotion) private var reduceMotion

    var body: some View {
        ScrollViewReader { scroll in
            layout.task(id: showsGrades) {
                // With very large text the page has scrolled away from the board of the next item.
                guard showsGrades else { return textSize.isAccessibilitySize ? scroll.scrollTo(TrainerLayoutMark.top, anchor: .top) : () }
                guard (try? await Task.sleep(for: .milliseconds(250))) != nil else { return }
                withAnimation(RCMotion.fade.animation(reduceMotion: reduceMotion)) {
                    scroll.scrollTo(TrainerLayoutMark.grades, anchor: textSize.isAccessibilitySize ? .top : .bottom)
                }
            }
        }
    }

    private var layout: some View {
        GeometryReader { proxy in
            let room = TrainerRoom(size: proxy.size)
            if room.isWide {
                HStack(alignment: .top, spacing: 0) {
                    VStack(alignment: .leading, spacing: RCSpacing.s12) {
                        stage(room).frame(width: room.board, height: room.board)
                        line()
                    }
                    .padding(RCSpacing.s16)
                    .frame(maxHeight: .infinity, alignment: .top)
                    VStack(spacing: 0) {
                        status(room).padding(RCSpacing.s16)
                        RCRule()
                        sheetScroll(room)
                        bar()
                    }
                    .frame(maxWidth: .infinity)
                    .background(RCColor.surface, ignoresSafeAreaEdges: [.bottom, .trailing])
                    .overlay(alignment: .leading) { Rectangle().fill(RCColor.border).frame(width: RCStroke.hairline) }
                }
            } else if textSize.isAccessibilitySize {
                // Very large text needs the whole page: only the bar stays.
                VStack(spacing: 0) {
                    ScrollView {
                        VStack(spacing: RCSpacing.s12) {
                            status(room).padding(.horizontal, RCSpacing.screenMargin).id(TrainerLayoutMark.top)
                            stage(room).frame(width: room.board, height: room.board)
                            line().padding(.horizontal, RCSpacing.screenMargin)
                            sheet(room).padding(RCSpacing.screenMargin).frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    bar()
                }
            } else {
                VStack(spacing: 0) {
                    status(room).padding(.horizontal, RCSpacing.screenMargin).frame(minHeight: room.status, alignment: .top)
                    stage(room).frame(width: room.board, height: room.board).frame(maxWidth: .infinity)
                    if room.isShort { Color.clear.frame(height: RCSpacing.s8) } else {
                        line().padding(.horizontal, RCSpacing.screenMargin).frame(height: 36)
                    }
                    RCRule()
                    sheetScroll(room).background(RCColor.surface, ignoresSafeAreaEdges: [])
                    bar()
                }
            }
        }
    }

    private func sheetScroll(_ room: TrainerRoom) -> some View {
        ScrollView {
            sheet(room)
                .padding(.horizontal, RCSpacing.screenMargin)
                .padding(.vertical, RCSpacing.s12)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollBounceBehavior(.basedOnSize)
    }
}

/// The bar of a trainer: 56 high on the surface colour, higher when large text puts its buttons in a column.
struct TrainerBar<Content: View>: View {
    @ViewBuilder let content: () -> Content
    @State private var height = RCSize.controlBar

    var body: some View {
        content()
            .padding(.horizontal, RCSpacing.screenMargin)
            .padding(.vertical, RCSpacing.s6)
            .frame(maxWidth: .infinity, minHeight: RCSize.controlBar)
            .background(RCColor.surface, ignoresSafeAreaEdges: .bottom)
            .overlay(alignment: .top) { RCRule() }
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
            .rcToastInset(height)
    }
}

/// What the coach says about the move: a round C, the words, "Verified" when the engine checked them.
struct CoachNote: View {
    enum Tone { case neutral, good, bad }
    let text: String
    var tone = Tone.neutral
    var isVerified = false

    var body: some View {
        HStack(alignment: .top, spacing: RCSpacing.sheetGap) {
            Text(verbatim: "C").rcTextStyle(RCType.uiStrong, capped: true).foregroundStyle(RCColor.onAccent)
                .frame(width: RCSize.avatarXS, height: RCSize.avatarXS).background(Circle().fill(RCColor.accent))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: RCSpacing.s6) {
                Text(verbatim: text).rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
                    .fixedSize(horizontal: false, vertical: true)
                if isVerified { RCTag("Verified", tone: .good, icon: .statusGood) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(RCSpacing.sheetGap)
        .background(fill, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(border, lineWidth: RCStroke.hairline) }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Coach: \(text)\(isVerified ? " Verified." : "")")
        .accessibilityIdentifier("trainer-note")
    }

    private var fill: Color {
        switch tone {
        case .neutral: RCColor.bg
        case .good: RCColor.reviewGoodFill
        case .bad: RCColor.reviewBadFill
        }
    }

    private var border: Color {
        switch tone {
        case .neutral: RCColor.border
        case .good: RCColor.reviewGoodBorder
        case .bad: RCColor.reviewBadBorder
        }
    }
}

/// "How well did you know it?": Again, Hard, Good, Easy, each with the time until the item comes back (07 §8.1).
struct GradeBar: View {
    let previews: GradePreviews?
    let suggested: TrainGrade
    let note: String
    let isBusy: Bool
    let grade: @MainActor (TrainGrade) -> Void
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            SectionLabel("How well did you know it?")
            // Four in a row: all of them are in reach of a thumb without scrolling.
            let count = textSize.isAccessibilitySize ? 1 : textSize > .xxLarge ? 2 : 4
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: RCSpacing.s6), count: count), spacing: RCSpacing.s6) {
                ForEach(TrainGrade.allCases, id: \.self) { button($0) }
            }
            if !note.isEmpty { Text(verbatim: note).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft) }
        }
    }

    private func button(_ grade: TrainGrade) -> some View {
        let isSuggested = grade == suggested
        let label = previews?[grade]?.label
        return Button { self.grade(grade) } label: {
            VStack(spacing: RCSpacing.s2) {
                Text(verbatim: Self.title(grade)).rcTextStyle(RCType.button)
                if let label, label.contains(where: \.isNumber) { Text(verbatim: label).rcTextStyle(RCType.rating) }
            }
            .foregroundStyle(isSuggested ? RCColor.onAccent : RCColor.text)
            .frame(maxWidth: .infinity, minHeight: 56)
            .background(isSuggested ? RCColor.accent : RCColor.surface, ignoresSafeAreaEdges: [])
            .overlay { Rectangle().strokeBorder(isSuggested ? RCColor.accent : RCColor.borderStrong, lineWidth: RCStroke.hairline) }
        }
        .buttonStyle(.rcCard)
        .disabled(isBusy)
        .accessibilityLabel(Self.spoken(grade, label: label, isSuggested: isSuggested, isPractice: previews == nil))
        .accessibilityIdentifier("grade-\(grade.rawValue)")
    }

    static func title(_ grade: TrainGrade) -> String {
        switch grade {
        case .again: "Again"
        case .hard: "Hard"
        case .good: "Good"
        case .easy: "Easy"
        case .unknown: ""
        }
    }

    static func spoken(_ grade: TrainGrade, label: String?, isSuggested: Bool, isPractice: Bool) -> String {
        guard !isPractice else { return "\(title(grade)), practice: no schedule change" }
        let next = label.map { ", next review in \($0.replacingOccurrences(of: "< ", with: "under "))" } ?? ""
        return title(grade) + next + (isSuggested ? ", suggested" : "")
    }
}

/// The end of a session on the runner's sheet (07 §7.9).
struct DoneBlock: View {
    let text: String
    let isSaving: Bool
    var note: String?
    let isEnding: Bool
    var isRestarting = false
    let summary: @MainActor () -> Void
    var again: (@MainActor () -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            RCBanner(text, kind: .good)
            if isSaving { Text("Saving your results…").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
            if let note { Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
            RCButton("See Session Summary", size: .large, fills: true, isLoading: isEnding, action: summary)
                .accessibilityIdentifier("runner-summary")
            if let again {
                RCButton("Start Again", kind: .secondary, size: .large, fills: true, isLoading: isRestarting, action: again)
            }
        }
    }
}
