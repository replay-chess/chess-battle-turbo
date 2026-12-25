import Foundation
import SwiftUI
import Testing
import os

@testable import RCDesign

/// A clock that a test moves. It knows who sleeps, so that a test can wait until everything that is due has happened.
private final class HandClock: Clock, Sendable {
    struct Instant: InstantProtocol {
        var offset: Duration = .zero
        func advanced(by duration: Duration) -> Instant { Instant(offset: offset + duration) }
        func duration(to other: Instant) -> Duration { other.offset - offset }
        static func < (a: Instant, b: Instant) -> Bool { a.offset < b.offset }
    }
    private struct State {
        var now = Instant()
        var sleepers: [UUID: (deadline: Instant, wake: CheckedContinuation<Void, any Error>)] = [:]
    }
    private let state = OSAllocatedUnfairLock(initialState: State())
    var now: Instant { state.withLock { $0.now } }
    var minimumResolution: Duration { .zero }
    var hasSleeper: Bool { state.withLock { !$0.sleepers.isEmpty } }

    func sleep(until deadline: Instant, tolerance: Duration?) async throws {
        let id = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { wake in
                let isOver = state.withLock { state in
                    if Task.isCancelled || state.now >= deadline { return true }
                    state.sleepers[id] = (deadline, wake)
                    return false
                }
                if isOver { wake.resume(with: Task.isCancelled ? .failure(CancellationError()) : .success(())) }
            }
        } onCancel: {
            state.withLock { $0.sleepers.removeValue(forKey: id) }?.wake.resume(throwing: CancellationError())
        }
    }

    func move(_ duration: Duration) {
        let due = state.withLock { state in
            state.now = state.now.advanced(by: duration)
            let due = state.sleepers.filter { $0.value.deadline <= state.now }
            for id in due.keys { state.sleepers.removeValue(forKey: id) }
            return due.values.map(\.wake)
        }
        for wake in due { wake.resume() }
    }
}

@MainActor @Suite("Toasts")
struct ToastTests {
    private let clock = HandClock()
    private final class Ear { var heard: [String] = [] }
    private let ear = Ear()

    private func center(hasVoiceOver: Bool = false) -> RCToastCenter {
        RCToastCenter(clock: clock, announce: { [ear] in ear.heard.append(String($0.spoken.characters)) }, hasVoiceOver: { hasVoiceOver })
    }

    /// Time passes in small steps, as on a screen: everything that is due happens.
    private func pass(_ seconds: Double, _ toasts: RCToastCenter) async {
        await settle(toasts)
        for _ in 0..<Int((seconds * 10).rounded()) {
            clock.move(.milliseconds(100))
            await settle(toasts)
        }
    }

    /// While a toast is shown its timer sleeps; until then something is still on its way.
    private func settle(_ toasts: RCToastCenter) async {
        for _ in 0..<5000 where toasts.current != nil && !clock.hasSleeper { try? await Task.sleep(for: .milliseconds(1)) }
    }

    @Test("each kind has its time, and a toast can have its own")
    func duration() async {
        #expect(RCToast.Kind.allCases.map(\.duration) == [3, 3, 8, 8, 6, 6])
        #expect(RCToast("a", kind: .error).duration == 8)
        let toasts = center()
        toasts.show(RCToast("Vera challenges you", action: .init("Accept") {}, id: "chl:A", seconds: 60))
        await pass(59, toasts)
        #expect(toasts.current?.id == "chl:A")
        await pass(1.5, toasts)
        #expect(toasts.current == nil)
        toasts.show("Link copied.", kind: .success)
        await pass(2.5, toasts)
        #expect(toasts.current != nil)
        await pass(1, toasts)
        #expect(toasts.current == nil)
    }

    @Test("several at once are all seen, in order, each for its time")
    func queue() async {
        let toasts = center()
        toasts.show("One")
        toasts.show("Two", kind: .error)
        toasts.show("Three")
        #expect(toasts.current?.text == "One")
        #expect(toasts.waiting.map(\.text) == ["Two", "Three"])
        await pass(3.2, toasts)
        #expect(toasts.current?.text == "Two")
        // An error gives way after six seconds when somebody waits.
        await pass(5.5, toasts)
        #expect(toasts.current?.text == "Two")
        await pass(1, toasts)
        #expect(toasts.current?.text == "Three")
        await pass(3.2, toasts)
        #expect(toasts.current == nil)
        #expect(ear.heard == ["One", "Two", "Three"])
    }

    @Test("one that stays long gives way after its turn and comes back for the rest")
    func standing() async {
        let toasts = center()
        toasts.show(RCToast("Vera challenges you", action: .init("Accept") {}, id: "chl:A", seconds: 60))
        await pass(2, toasts)
        toasts.show("Link copied.")
        #expect(toasts.current?.id == "chl:A")
        await pass(4.5, toasts)
        #expect(toasts.current?.text == "Link copied.")
        await pass(3.2, toasts)
        #expect(toasts.current?.id == "chl:A")
        // Its turn was long ago: a new one is shown at once.
        await pass(20, toasts)
        toasts.show("Undone.")
        await pass(0.2, toasts)
        #expect(toasts.current?.text == "Undone.")
        await pass(3.2, toasts)
        #expect(toasts.current?.id == "chl:A")
        await pass(32, toasts)
        #expect(toasts.current?.id == "chl:A")
        await pass(2.5, toasts)
        #expect(toasts.current == nil)
        // It is told once, not each time it comes back.
        #expect(ear.heard == ["Vera challenges you Accept, button.", "Link copied.", "Undone."])
    }

    @Test("the same id takes the place of the older one, shown or waiting")
    func replaces() async {
        let toasts = center()
        toasts.show(RCToast("One player joined", id: "room"))
        toasts.show(RCToast("Draw declined", id: "game"))
        toasts.show("Last")
        await pass(2, toasts)
        toasts.show(RCToast("Two players joined", id: "room"))
        toasts.show(RCToast("Draw accepted", id: "game"))
        #expect(toasts.current?.text == "Two players joined")
        #expect(toasts.waiting.map(\.text) == ["Draw accepted", "Last"])
        // Its time starts again.
        await pass(2, toasts)
        #expect(toasts.current?.text == "Two players joined")
        // The same words are the same message; two with an Undo button are two.
        toasts.show("Last")
        #expect(toasts.waiting.count == 2)
        toasts.show(.undo("Position removed.") {})
        toasts.show(.undo("Position removed.") {})
        #expect(toasts.waiting.count == 4)
    }

    @Test("an old one cannot close the new one; closing goes on to the next")
    func dismiss() {
        let toasts = center()
        let old = RCToast("One", id: "same")
        toasts.show(old)
        toasts.show(RCToast("Two", id: "same"))
        toasts.dismiss(old)
        #expect(toasts.current?.text == "Two")
        toasts.show("Three")
        toasts.show(RCToast("Four", id: "four"))
        toasts.dismiss(toasts.current)
        #expect(toasts.current?.text == "Three")
        toasts.dismiss(id: "four")
        #expect(toasts.waiting.isEmpty)
        toasts.dismiss()
        #expect(toasts.current == nil)
        toasts.show("Five")
        toasts.show("Six")
        toasts.dismissAll()
        #expect(toasts.current == nil)
        #expect(toasts.waiting.isEmpty)
    }

    @Test("with VoiceOver there is time to find the button")
    func voiceOver() async {
        let toasts = center(hasVoiceOver: true)
        toasts.show(.undo("Position removed.") {})
        await pass(19, toasts)
        #expect(toasts.current != nil)
        await pass(1.5, toasts)
        #expect(toasts.current == nil)
        #expect(ear.heard == ["Position removed. Undo, button."])
        #expect(RCToast("x", kind: .error).spoken.accessibilitySpeechAnnouncementPriority == .high)
        #expect(RCToast("x").spoken.accessibilitySpeechAnnouncementPriority == .low)
    }

    @Test("a screen that opens later draws the line from where it is")
    func rest() async {
        let toasts = center()
        let toast = RCToast("One", seconds: 10)
        toasts.show(toast)
        await pass(4, toasts)
        #expect(toasts.rest(of: toast) == .seconds(6))
        #expect(toasts.rest(of: RCToast("Other")) == .zero)
    }
}
