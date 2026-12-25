#if DEBUG
import RCDesign
import SwiftUI

struct GalleryType: View {
    var body: some View {
        GallerySection("Type") {
            ForEach(RCType.all, id: \.name) { item in
                VStack(alignment: .leading, spacing: RCSpacing.s2) {
                    Text(verbatim: "\(item.name) \(item.style.size.formatted())").rcTextStyle(RCType.axis).foregroundStyle(RCColor.textSoft)
                    Text(verbatim: "Play it again, 1184 → 1192").rcTextStyle(item.style).foregroundStyle(RCColor.text)
                }
            }
        }
    }
}

struct GalleryColors: View {
    private let grounds: [(String, Color)] = [
        ("bg", RCColor.bg), ("surface", RCColor.surface), ("fill", RCColor.fill), ("accentTint", RCColor.accentTint),
        ("goodBackground", RCColor.goodBackground), ("warnBackground", RCColor.warnBackground), ("badBackground", RCColor.badBackground),
    ]
    private let inks: [(String, Color)] = [
        ("text", RCColor.text), ("soft", RCColor.textSoft), ("second", RCColor.textSecondary), ("good", RCColor.good), ("warn", RCColor.warn),
        ("bad", RCColor.bad),
    ]

    var body: some View {
        GallerySection("Colours") {
            ForEach(grounds, id: \.0) { ground in
                VStack(alignment: .leading, spacing: RCSpacing.s8) {
                    Text(verbatim: ground.0).rcTextStyle(RCType.axis).foregroundStyle(RCColor.textSoft)
                    RCFlow(spacing: RCSpacing.s12, rowSpacing: RCSpacing.s4) {
                        ForEach(inks, id: \.0) { Text(verbatim: $0.0).rcTextStyle(RCType.uiStrong).foregroundStyle($0.1) }
                    }
                }
                .padding(RCSpacing.s12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(ground.1, ignoresSafeAreaEdges: [])
                .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
            }
        }
    }
}

struct GalleryIcons: View {
    var body: some View {
        GallerySection("Icons") {
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: RCSpacing.s8), count: 6), spacing: RCSpacing.s16) {
                ForEach(RCIcon.allCases, id: \.self) { icon in
                    icon.view(size: 24).foregroundStyle(RCColor.text)
                }
            }
        }
    }
}

struct GalleryControls: View {
    var body: some View {
        GallerySection("Buttons") {
            ForEach(RCButton.Kind.allCases, id: \.self) { kind in
                RCFlow {
                    RCButton("Play Game", kind: kind) {}
                    RCButton("Play Game", icon: .tabPlay, kind: kind) {}
                    RCButton("Play Game", kind: kind) {}.disabled(true)
                    RCButton("Play Game", kind: kind, isLoading: true) {}
                }
            }
        }
        GallerySection("Sizes") {
            RCFlow {
                RCButton("Small", size: .small) {}
                RCButton("Medium") {}
                RCButton("Large", size: .large) {}
            }
            RCButton("Start Review", trailingIcon: .forward, size: .large, fills: true) {}
            RCButton("Saving", size: .large, fills: true, isLoading: true, loadingTitle: "Saving…") {}
            RCButtonRow {
                RCButton("Rematch", icon: .rematch, kind: .control, fills: true) {}
                RCButton("Board", kind: .control, fills: true, isOn: true) {}
                RCButton("Share", icon: .share, kind: .control, fills: true) {}
            }
            RCButtonRow {
                RCButton("Keep Playing", kind: .secondary, fills: true) {}
                RCButton("Resign and Start a New Game", kind: .danger, fills: true) {}
            }
        }
        GallerySection("Icon buttons") {
            ForEach(RCIconButton.Kind.allCases, id: \.self) { kind in
                HStack(spacing: RCSpacing.s8) {
                    RCIconButton(.settings, label: "Settings", kind: kind, size: .small) {}
                    RCIconButton(.settings, label: "Settings", kind: kind) {}
                    RCIconButton(.settings, label: "Settings", kind: kind, size: .large) {}
                    RCIconButton(.soundOn, label: "Sound", kind: kind, isOn: true) {}
                    RCIconButton(.settings, label: "Settings", kind: kind, isLoading: true) {}
                    RCIconButton(.settings, label: "Settings", kind: kind) {}.disabled(true)
                }
            }
        }
        GallerySection("Tags") {
            ForEach(RCTag.Size.allCases, id: \.self) { size in
                RCFlow {
                    RCTag("Won", tone: .good, size: size)
                    RCTag("Lost", tone: .bad, size: size)
                    RCTag("Draw", size: size)
                    RCTag("Due", tone: .warn, size: size)
                    RCTag("New", tone: .ink, size: size)
                    RCTag("Rated", size: size, icon: .tournaments)
                }
            }
            HStack(spacing: RCSpacing.s12) {
                RCCountBadge(3)
                RCCountBadge(12)
                RCCountBadge(120)
                RCCountBadge(4, isNeutral: true)
                RCOfflineChip(isOffline: true)
            }
            HStack(spacing: RCSpacing.s8) { ForEach(RCMoveGrade.allCases, id: \.self) { RCGradeBadge($0, size: 20) } }
        }
    }
}

struct GalleryChoices: View {
    @State private var time = "5+3"
    @State private var side = "Random"
    @State private var tab = "Overview"
    @State private var pool = "Blitz"
    @State private var isOn = true
    @State private var isOff = false
    @State private var volume = 60.0
    @State private var strength = 1200.0
    @State private var rows = 3
    @State private var theme = RCBoardThemeID.graphite

    var body: some View {
        GallerySection("Chips") {
            RCChipGroup(["1+0", "3+2", "5+3", "10+0", "15+10", "30+0"], selection: $time, columns: 3) { $0 }
            RCFlow {
                RCChip("Endgames", isOn: true) {}
                RCChip("Pins", isOn: false) {}
                RCChip("Forks", icon: .themes, isOn: false) {}
                RCChip("Kasparov", isOn: true, isRemovable: true) {}
                RCChip("Locked", isOn: false) {}.disabled(true)
            }
        }
        GallerySection("Tabs") {
            RCTabs(["Overview", "Games", "Stats", "Milestones"], selection: $tab, count: { $0 == "Games" ? 12 : 0 }) { $0 }
            RCTabs(["Overview", "Games", "Stats"], selection: $tab, style: .overline) { $0 }
        }
        GallerySection("Segmented") {
            RCSegmented(["White", "Random", "Black"], selection: $side) { $0 }
            RCSegmented(["Bullet", "Blitz", "Rapid"], selection: $pool, hugs: true, isCompact: true) { $0 }
            RCSegmented(["Bullet", "Blitz", "Rapid"], selection: $pool, detail: { $0 == "Blitz" ? "1184" : "1210" }) { $0 }
        }
        GallerySection("Switches") {
            VStack(spacing: 0) {
                RCSwitchRow("Show Legal Moves", isOn: $isOn)
                RCRule(RCColor.borderSubtle)
                RCSwitchRow("Haptics", note: "Small taps when a piece lands and when something needs you.", icon: .settingsSounds, isOn: $isOff)
                RCRule(RCColor.borderSubtle)
                RCSwitchRow("Not Now", isOn: $isOn).disabled(true)
            }
            RCCheckbox("Blunders", note: "18 games", isOn: $isOn)
            RCCheckbox("Openings", isOn: $isOff)
            RCCheckbox("All of them", state: .some) {}
            RCCheckbox("Not available", state: .off) {}.disabled(true)
        }
        GallerySection("Radio") {
            VStack(spacing: RCSpacing.s8) {
                RCRadioRow("Standard", note: "Pieces fill most of the square.", isOn: isOn) { isOn = true }
                RCRadioRow("Large", isOn: !isOn) { isOn = false }
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 112), spacing: RCSpacing.s8)], spacing: RCSpacing.s8) {
                ForEach(RCBoardThemeID.allCases) { id in
                    RCSwatch(id.theme.label, isOn: theme == id) { theme = id } preview: {
                        RCThemePreview(id)
                    }
                }
            }
        }
        GallerySection("Sliders") {
            RCSlider("Volume", value: $volume, in: 0...100, step: 5) { "\(Int($0)) %" }
            RCSlider("Strength", value: $strength, in: 400...2000, step: 400, ticks: ["400", "800", "1200", "1600", "2000"]) { "≈\(Int($0))" }
            RCSlider("Off", value: .constant(20), in: 0...100) { "\(Int($0))" }.disabled(true)
            RCStepper("Rounds", value: $rows, in: 1...9)
        }
    }
}

struct GalleryFields: View {
    @State private var name = "knightowl_88"
    @State private var empty = ""
    @State private var password = "secret"
    @State private var code = "4821"
    @State private var note = "The rook on the seventh rank is worth more than the pawn, because it cuts off the king and attacks b7."
    @State private var level = "Club player"
    @FocusState private var hasFocus: Bool

    var body: some View {
        GallerySection("Fields") {
            RCField("Username", hint: "3 to 20 letters, digits and _.") { RCTextField("Username", text: $name) }
            RCField("Email", error: "This address is already in use.") { RCTextField("you@example.com", text: $name) }
            RCField("Email") { RCTextField("you@example.com", text: $empty).focused($hasFocus) }
            RCField("Password") { RCTextField("Password", text: $password, isSecret: true, isLarge: true) }
            RCField("Not now") { RCTextField("Not now", text: $name) }.disabled(true)
        }
        GallerySection("Search") {
            RCSearchField("Search openings", text: $empty)
            RCSearchField("Search openings", text: $name)
            RCField("Level") { RCSelect(["New to chess", "Club player", "Expert"], selection: $level) { $0 } }
        }
        GallerySection("Code") {
            GalleryCode(code: $code)
            RCField(nil, error: "That code is wrong. Try again.") { GalleryCode(code: $code) }
        }
        GallerySection("Text area") {
            RCTextArea("Ask about this position", text: $empty)
            RCTextArea("Ask about this position", text: $note)
        }
    }

    /// Without the keyboard that a code field opens.
    private struct GalleryCode: View {
        @Binding var code: String
        var body: some View { RCCodeField(code: $code, takesFocus: false) { _ in } }
    }
}

struct GalleryRows: View {
    @State private var isOpen = true

    var body: some View {
        GallerySection("Cards") {
            RCCard { Text("A plain card").rcTextStyle(RCType.body) }
            RCCard("Today", action: ("See All", {})) { Text("With a header").rcTextStyle(RCType.body) }
            RCCard(isSelected: true) { Text("Selected").rcTextStyle(RCType.body) }
            Button {} label: {
                RCCard {
                    HStack {
                        VStack(alignment: .leading, spacing: RCSpacing.s4) {
                            Text("Play a Bot").rcTextStyle(RCType.cardSerif)
                            Text("Any strength from 400 to 2000").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                        }
                        .foregroundStyle(RCColor.text)
                        Spacer()
                        RCRowArrow()
                    }
                }
            }
            .buttonStyle(.rcCard)
        }
        GallerySection("Rows") {
            RCStack {
                RCRow("Mistake Bank", subtitle: "12 positions are due", icon: .mistakeBank, action: {})
                RCRow("Puzzles", subtitle: "Rating 1420", icon: .puzzles, action: {}) { RCTag("New", tone: .ink) }
                RCRow("knightowl_88", subtitle: "Blitz 5+3 · yesterday") {} leading: {
                    RCMiniBoard(fen: galleryFEN, size: 44)
                } trailing: {
                    VStack(alignment: .trailing, spacing: RCSpacing.s4) {
                        RCTag("Won", tone: .good)
                        Text("+8").rcTextStyle(RCType.rating).foregroundStyle(RCColor.good)
                    }
                }
            }
        }
        GallerySection("Settings") {
            RCRowGroup("Account", note: "Deleting the account cannot be undone.") {
                RCSettingsRow("Board", icon: .settingsBoard, value: "Graphite") {}
                RCSettingsRow("Membership", icon: .settingsMembership, note: "Renews on 3 January") {}
                RCSettingsRow("Help", icon: .help, end: .external) {}
                RCSettingsRow("Sign Out", icon: .signOut, end: .none, isDanger: true) {}
            }
            RCDisclosure("What counts as a mistake?", isOpen: $isOpen) {
                Text("A move that lowers your winning chance by ten points or more.").rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            }
        }
        GallerySection("Header", isWide: true) {
            RCPageHeader("Your Games", overline: "Review", subtitle: "Every game you have played here.", info: "Imported games count too.") {
                RCButton("Import", kind: .secondary) {}
            }
        }
    }
}

struct GalleryFeedback: View {
    var body: some View {
        GallerySection("Toasts", isWide: true) {
            VStack(spacing: RCSpacing.s12) {
                RCToastView(RCToast("Link copied.", kind: .success)) {}
                RCToastView(RCToast("Premove set: Nf3. Tap the piece again to cancel.")) {}
                RCToastView(RCToast("Reconnecting… the study timer keeps running.", kind: .warning)) {}
                RCToastView(RCToast("Something went wrong on the game server.", kind: .error)) {}
                RCToastView(RCToast("First review finished.", kind: .achievement)) {}
                RCToastView(.undo("Position removed.") {}) {}
                RCToastView(RCToast("a_very_long_name_88 accepted your challenge", kind: .success, action: .init("Go to the Board") {}, seconds: 600)) {}
            }
            .frame(maxWidth: .infinity)
        }
        GallerySection("Banners") {
            ForEach(RCBanner.Kind.allCases, id: \.self) { kind in
                RCBanner("Your membership ends on 3 January.", title: kind == .warn ? "Renew Soon" : nil, kind: kind)
            }
            RCBanner("You are offline. Games you finish now are sent later.", kind: .warn, action: ("Retry", {}), dismiss: {})
            RCBanner("Server restarting in 0:42 · Games in progress will resume.", kind: .info, style: .bar, dismiss: {})
            RCBanner("Payment did not go through.", kind: .bad, style: .bar, action: ("Update", {}))
        }
        GallerySection("Progress") {
            RCProgressBar(0.38, label: "Analysis")
            RCProgressBar(0.7, height: 2, label: "Import")
            RCStackedBar(good: 12, neutral: 3, bad: 7, label: "12 won, 3 drawn, 7 lost")
            RCStepProgress(step: 2, of: 5)
            RCFlow(spacing: RCSpacing.s16) {
                RCSpinner()
                RCSpinner(size: 24)
                RCRing(share: 0.62, size: 36)
                RCRing(share: 0.3, size: 22, color: RCColor.warn)
                RCCountdown(until: .now + 24, total: 30)
                RCCountdown(until: .now + 4.6, total: 30, color: RCColor.warn)
            }
        }
        GallerySection("Skeletons") {
            RCSkeletonGroup {
                VStack(spacing: 0) {
                    RCSkeletonRow()
                    RCSkeletonRow()
                    RCPlayerBarSkeleton()
                }
            }
        }
    }
}

struct GalleryEmpty: View {
    var body: some View {
        GallerySection("Page") {
            RCEmptyState(
                "No Games Yet", message: "Your games appear here after you play or import them.", icon: .tabReview,
                primary: .init("Play a Game") {}, link: .init("Import from Chess.com") {})
        }
        GallerySection("Card") {
            RCCard { RCEmptyState("Caught Up", message: "The next position is due tomorrow.", icon: .selected, style: .card) }
        }
        GallerySection("Error") {
            RCErrorState("This Review Didn’t Load", message: "Your moves and grades are safe.") { try? await Task.sleep(for: .seconds(2)) }
            RCCard {
                RCErrorState("Couldn’t Load Puzzles", message: "Check your connection and try again.", style: .card, art: .offline) {}
            }
        }
    }
}

struct GalleryOverlays: View {
    let opens: String?
    @State private var showsSheet = false
    @State private var showsMenu = false
    @State private var showsLong = false
    @State private var showsDialog = false
    @State private var showsQuestion = false
    @State private var name = "knightowl_88"
    @State private var theme = "Dark"
    @State private var last = "nothing yet"
    @Environment(\.toasts) private var toasts

    var body: some View {
        GallerySection("Overlays") {
            RCButton("Sheet", kind: .secondary) { showsSheet = true }
            RCButton("Menu", kind: .secondary) { showsMenu = true }
            RCButton("Long Sheet", kind: .secondary) { showsLong = true }
            RCButton("Dialog", kind: .secondary) { showsDialog = true }
            RCButton("Question", kind: .secondary) { showsQuestion = true }
            RCButton("Toast", kind: .secondary) { toasts?.show("Link copied.", kind: .success) }
            RCButton("Undo Toast", kind: .secondary) { toasts?.show(.undo("Position removed.") { last = "undone" }) }
            RCButton("Three Toasts", kind: .secondary) { showThree() }
            HStack {
                Text("About accuracy").rcTextStyle(RCType.body)
                RCInfoButton("Accuracy compares your moves with the engine’s. 100 means every move kept the winning chance.", about: "Accuracy")
            }
            Text(verbatim: "Last: \(last)").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft).accessibilityIdentifier("last")
        }
        .rcSheet(isPresented: $showsSheet, title: "Resign this game?") {
            Text("You lose 8 rating points. knightowl_88 wins.").rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            RCTextField("Name", text: $name)
            RCButton("Resign", kind: .danger, size: .large, fills: true) { showsSheet = false }
            RCButton("Keep Playing", kind: .secondary, size: .large, fills: true) { showsSheet = false }
        }
        .rcSheet(isPresented: $showsMenu, title: "More", onClosed: { last = "menu closed" }) {
            VStack(spacing: 0) {
                RCMenuRow("Flip Board", icon: .flipBoard) { showsMenu = false }
                RCMenuRow("Sound · On", icon: .soundOn, isOn: true) { showsMenu = false }
                RCMenuRow("Board Settings", icon: .settings, note: "Theme, pieces and how you move") { showsMenu = false }
                RCMenuRow("Resign…", icon: .resign, isDanger: true) { showsMenu = false }
            }
        }
        .rcSheet(isPresented: $showsLong, title: "Moves", height: .medium) {
            RCMoveList(galleryMoves, earlier: galleryEarlier, current: 40) { _ in showsLong = false }
        }
        .rcDialog(
            isPresented: $showsDialog, title: "Delete This Lesson Plan?", message: "Your notes and stars go with it. This cannot be undone.",
            confirm: "Delete"
        ) { last = "deleted" }
        .rcDialog(
            isPresented: $showsQuestion, title: "Leave the Tournament?", message: "You can join again until round 3 starts.", confirm: "Leave",
            isDanger: false, cancel: "Stay"
        ) { last = "left" }
        .task {
            // For a screenshot: the overlay is there without a tap.
            switch opens {
            case "sheet": showsSheet = true
            case "menu": showsMenu = true
            case "long": showsLong = true
            case "dialog": showsDialog = true
            case "question": showsQuestion = true
            case "three": showThree()
            case "toast": toasts?.show("Something went wrong on the game server.", kind: .error)
            default: break
            }
        }
    }

    /// A challenge for a minute, and two more that come at the same moment.
    private func showThree() {
        toasts?.show(
            RCToast("Vera challenges you to a new game (5+3)", action: .init("Accept") { last = "accepted" }, id: "chl:gallery", seconds: 60))
        toasts?.show("Link copied.", kind: .success)
        toasts?.show("Your export is ready.", kind: .success)
    }
}

struct GalleryData: View {
    @State private var ply: Int? = 23

    @ViewBuilder private var large: some View {
        RCStatTile("Solved", value: "17", detail: "of 20", size: .large)
        RCStatTile("Rating", value: "1420", detail: "−6", tone: .bad, size: .large)
    }

    private var ratings: [RCRatingPoint] {
        let values = [1146, 1152, 1139, 1144, 1160, 1158, 1171, 1165, 1149, 1156, 1170, 1184, 1192, 1186, 1179, 1184]
        return values.enumerated().map { RCRatingPoint(date: Date(timeIntervalSince1970: 1_790_000_000 + Double($0) * 432_000), rating: $1) }
    }

    /// A made-up game: level, then better, a mistake, and a win.
    private var shares: [Double] {
        (0...56).map { i in
            let x = Double(i)
            return min(98, max(3, 50 + 9 * sin(x / 4) + (x > 24 ? -18 : 0) + (x > 33 ? 34 : 0) + (x > 45 ? (x - 45) * 4 : 0)))
        }
    }

    var body: some View {
        GallerySection("Avatars") {
            RCFlow(spacing: RCSpacing.s12) {
                RCAvatarView("knightowl_88", size: RCSize.avatarXS)
                RCAvatarView("Martin K", size: RCSize.avatarS)
                RCAvatarView("Ada Lovelace", size: RCSize.avatarM)
                RCAvatarView("Rosa", size: RCSize.avatarL)
                RCAvatarView("Boris S", size: RCSize.avatarXL)
            }
            RCFlow(spacing: RCSpacing.s12) {
                ForEach(["a", "b", "c", "d", "e", "f"], id: \.self) { RCAvatarView("Player \($0)", seed: $0, size: RCSize.avatarM) }
                RCAvatarView("Bot", size: RCSize.avatarM, look: .neutral)
                RCAvatarView("You", size: RCSize.avatarM, look: .ink)
            }
        }
        GallerySection("Tiles") {
            RCStatGrid([
                .init("Accuracy", value: "84.2"), .init("Games", value: "128", detail: "+12", tone: .good), .init("Streak", value: "7"),
            ])
            ViewThatFits(in: .horizontal) {
                HStack(spacing: RCSpacing.s8) { large }
                VStack(spacing: RCSpacing.s8) { large }
            }
        }
        GallerySection("Rating") {
            RCCard(padding: .compact) {
                VStack(alignment: .leading, spacing: RCSpacing.s12) {
                    RCRatingChart(ratings, label: "Blitz rating, 1146 to 1184 in 75 days.")
                }
            }
            RCRatingChart([], label: "")
        }
        GallerySection("Evaluation") {
            RCEvalGraph(
                shares: shares, total: 60,
                marks: [
                    .init(ply: 8, grade: .inaccuracy), .init(ply: 24, grade: .blunder), .init(ply: 33, grade: .brilliant),
                    .init(ply: 40, grade: .mistake), .init(ply: 44, grade: .miss), .init(ply: 50, grade: .best),
                ], current: ply, onJump: { ply = $0 })
            HStack(spacing: RCSpacing.s16) {
                RCEvalBar(whiteShare: 62, orientation: .white, score: "+0.8")
                RCEvalBar(whiteShare: 62, orientation: .black, score: "−0.8")
            }
            HStack(spacing: RCSpacing.s16) {
                RCEvalBar(whiteShare: 62, orientation: .white, style: .tablet).frame(height: 120)
                RCEvalBar(whiteShare: 62, orientation: .black, style: .tablet).frame(height: 120)
                RCEvalBar(whiteShare: 100, orientation: .white, style: .tablet).frame(height: 120)
                RCEvalBar(whiteShare: 0, orientation: .white, style: .tablet).frame(height: 120)
            }
        }
        GallerySection("Stars") {
            HStack(spacing: RCSpacing.s24) {
                RCStars(2, size: 44, popsIn: true)
                VStack(alignment: .leading, spacing: RCSpacing.s8) { ForEach(0..<4, id: \.self) { RCStars($0) } }
            }
        }
    }
}

struct GalleryPlan: View {
    @State private var period = "Monthly"

    /// Made-up money: the real words come from the store.
    var body: some View {
        GallerySection("Plan") {
            RCPlanCard(
                "Coaching", price: "¤0.00", period: "/ \(period == "Monthly" ? "month" : "year")",
                features: [
                    "A coach that reads every game and tells you what cost you points", "Every mistake comes back until you know it",
                    "Puzzles from your own weak spots", "Unlimited reviews",
                ]
            ) {
                RCSegmented(["Monthly", "Yearly"], selection: $period, detail: { $0 == "Yearly" ? "Save 00 %" : nil }) { $0 }
                RCButton("Start Free Trial", size: .large, fills: true) {}
            }
        }
        GallerySection("Table") {
            RCPlanTable(
                head: .init("What happens after you start", "Free", "Coaching"),
                rows: [.init("Play people and bots", "Yes", "Yes"), .init("Coach reviews", "1 / day", "All"), .init("Mistake bank", "–", "All")])
        }
        GallerySection("Renew", isWide: true) {
            RCRenewCard(
                "Your Coach Is Waiting", message: "Your membership ended. The engine still grades every move.", button: "Continue Coaching",
                terms: "¤0.00 a month, renews until you cancel.",
                options: [
                    .init("Engine Only", note: "Grades without words", icon: .engineLineOnly) {}, .init("Not Now", icon: .notNow) {},
                ]
            ) {}
        }
    }
}
#endif
