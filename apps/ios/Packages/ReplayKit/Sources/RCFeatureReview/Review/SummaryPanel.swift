import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// Under the board outside the key moments: how far the analysis is, or what the coach says about the game.
struct SummaryPanel: View {
    let model: ReviewModel
    let isWide: Bool
    let isCompact: Bool
    @Environment(\.services) private var services

    var body: some View {
        Group {
            if model.isStale {
                RCBanner(ReviewCopy.stale, kind: .warn, action: ("Try Again", { Task { await model.load() } }))
            }
            if let stage = model.stage, stage != .done {
                AnalysisCard(model: model, stage: stage, showsNote: !isCompact)
                moveLine
                if model.grades?.gradedPlies ?? 0 > 0 { graph }
            } else if let review = model.review {
                facts(review)
                if let content = review.review {
                    if !content.summary.isEmpty {
                        let verified = isVerified(content.summary, content.textStatus)
                        CoachBlock(
                            content.summary, isVerified: verified,
                            isWriting: services.session.flag("review-llm-text") && content.textStatus == .template && content.textJobQueued == true)
                    }
                    outcome(review, content)
                }
                graph
                moveLine
                if isWide {
                    counts(review)
                    if let phase = review.review?.phaseLine, !phase.isEmpty {
                        Text(verbatim: phase).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                    }
                }
            }
        }
        .rcAnimation(RCMotion.fade, value: model.stage)
    }

    /// "Accuracy 78 · opp 85   RAPID 10+0 · C59 …"
    private func facts(_ review: GameReview) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s4) {
            if let accuracy = review.analysis?.accuracy, let line = ReviewCopy.accuracy(you: accuracy[review.you], opponent: accuracy[review.you.opposite]) {
                Text(verbatim: line).rcTextStyle(RCType.moveReview).fontWeight(.medium).foregroundStyle(RCColor.text)
            }
            Text(verbatim: ReviewCopy.meta(review.game)).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func outcome(_ review: GameReview, _ content: GameReview.Content) -> some View {
        if content.isClean {
            ReviewNote(tone: .good) {
                HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s8) {
                    RCIcon.selected.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.good)
                        .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 3 }
                    RCMoveProse(ReviewCopy.cleanNote(review), style: RCType.buttonSecondary).foregroundStyle(RCColor.text)
                }
                .accessibilityElement(children: .combine)
            }
        } else if model.moments.isEmpty {
            ReviewNote(tone: .plain) {
                Text(ReviewCopy.noMoments).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
            }
        }
    }

    @ViewBuilder private var graph: some View {
        if let grades = model.grades, let review = model.review, let line = model.line, grades.gradedPlies > 0 {
            let you = review.you
            RCEvalGraph(
                shares: (0...grades.gradedPlies).map { grades.evaluation(at: $0)?.seen(by: you).winPercent ?? 50 }, total: grades.totalPlies,
                marks: line.moves.indices.compactMap { ply in
                    line.mover(of: ply) == you ? grades.judgement(of: ply).map { .init(ply: ply, grade: $0.grade) } : nil
                },
                current: model.ply < 0 ? nil : model.ply, startLabel: "Move \(line.number(of: 0))",
                label: "Evaluation graph. Ticks mark your errors; swipe up or down to change the move.",
                spoken: { ply in
                    line.moves.indices.contains(ply) ? "\(line.text(of: ply)), \(grades.judgement(of: ply)?.label ?? "Not graded")" : "Start position"
                },
                onJump: { model.show($0) })
        }
    }

    @ViewBuilder private var moveLine: some View {
        if let move = model.moveLine {
            HStack(alignment: .top, spacing: RCSpacing.s8) {
                if let judgement = move.judgement { RCGradeBadge(judgement.grade).padding(.top, 1) }
                (Text(verbatim: move.move).font(RCType.move.font) + Text(verbatim: " · \(move.label)"))
                    .rcTextStyle(RCType.buttonSecondary)
                    .foregroundStyle(RCColor.text)
                    .layoutPriority(1)
                if let reason = move.reason {
                    RCMoveProse(reason, style: RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .accessibilityElement(children: .combine)
        } else {
            Text("Start position").rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
        }
    }

    @ViewBuilder private func counts(_ review: GameReview) -> some View {
        if let analysis = review.analysis {
            let rows = GameGrades.countRows(white: analysis.counts.w, black: analysis.counts.b, you: review.you)
            Grid(horizontalSpacing: RCSpacing.s16, verticalSpacing: RCSpacing.s6) {
                GridRow {
                    Text("Move").gridColumnAlignment(.leading)
                    Text("You").gridColumnAlignment(.trailing)
                    Text("Opp").gridColumnAlignment(.trailing)
                }
                .rcTextStyle(RCType.tag)
                .foregroundStyle(RCColor.textSoft)
                ForEach(rows, id: \.judgement) { row in
                    GridRow {
                        HStack(spacing: RCSpacing.s8) {
                            RCGradeBadge(row.judgement.grade)
                            Text(verbatim: row.judgement.label).rcTextStyle(RCType.ui)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        Text(verbatim: "\(row.yours)").rcTextStyle(RCType.moveReview)
                        Text(verbatim: "\(row.opponents)").rcTextStyle(RCType.moveReview)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .foregroundStyle(RCColor.text)
        }
    }
}

/// RV4: waiting, analysing, failed, too short.
struct AnalysisCard: View {
    let model: ReviewModel
    let stage: ReviewModel.Stage
    var showsNote = true
    @Environment(\.services) private var services
    @State private var showsHelp = false

    var body: some View {
        switch stage {
        case .queued(let eta): working(ReviewCopy.queued(etaSec: eta), percent: nil)
        case .running: working(ReviewCopy.running(model.progress), percent: model.progress.percent)
        case .writing(let step): working(ReviewCopy.writing(step), percent: model.progress.percent)
        case .failed(let retryable, let retryAt): failed(retryable, retryAt)
        case .skipped:
            ReviewNote(tone: .plain) { Text(ReviewCopy.tooShort).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text) }
        case .notReviewed:
            MembersOnly(reason: services.lockedReason ?? .expired)
        case .done: EmptyView()
        }
    }

    private func working(_ label: String, percent: Int?) -> some View {
        ReviewNote(tone: .plain) {
            HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s8) {
                RCSpinner().alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2 }
                Text(verbatim: label).rcTextStyle(RCType.uiStrong).frame(maxWidth: .infinity, alignment: .leading)
                if let percent { Text(verbatim: "\(percent)%").rcTextStyle(RCType.moveReview).foregroundStyle(RCColor.textSoft) }
            }
            .foregroundStyle(RCColor.text)
            if let percent { RCProgressBar(Double(percent) / 100, label: "Analysis") }
            Text(verbatim: ReviewCopy.engine(model.review?.analysis)).rcTextStyle(RCType.tag).foregroundStyle(RCColor.textSoft)
            if showsNote { Text(ReviewCopy.analysingNote).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func failed(_ retryable: Bool, _ retryAt: Date?) -> some View {
        ReviewNote(tone: .bad) {
            HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s8) {
                RCIcon.fieldError.scaled(size: RCSize.iconControl).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 3 }
                Text("Couldn’t finish analysis").rcTextStyle(RCType.button)
            }
            .foregroundStyle(RCColor.bad)
            Text(verbatim: failureText(retryable)).rcTextStyle(RCType.ui).foregroundStyle(RCColor.text)
            if retryable, let retryAt {
                TimelineView(.periodic(from: .now, by: 1)) { _ in
                    let left = Int(retryAt.timeIntervalSince(services.clock.now).rounded(.up))
                    Text(verbatim: ReviewCopy.countdown(left)).rcTextStyle(RCType.moveReview).foregroundStyle(RCColor.textSoft)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func failureText(_ retryable: Bool) -> String {
        guard retryable else { return ReviewCopy.failedForGood }
        guard let line = model.line else { return "" }
        guard let ply = model.failure?.failedAtPly else { return "The analysis did not start. Your moves are still here." }
        return ReviewText.failure(startPly: line.startPly, totalPlies: line.moves.count, failedAtPly: ply)
    }
}
