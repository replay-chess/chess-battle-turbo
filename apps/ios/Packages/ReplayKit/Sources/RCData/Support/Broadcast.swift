import Foundation
import os

/// One sender, any number of readers. A reader gets what is sent after it asked for its stream.
public final class Broadcast<Element: Sendable>: Sendable {
    private let readers = OSAllocatedUnfairLock<[UUID: AsyncStream<Element>.Continuation]>(initialState: [:])

    public init() {}

    public func stream() -> AsyncStream<Element> {
        let (stream, reader) = AsyncStream<Element>.makeStream()
        let id = UUID()
        readers.withLock { $0[id] = reader }
        reader.onTermination = { [weak self] _ in _ = self?.readers.withLock { $0.removeValue(forKey: id) } }
        return stream
    }

    public func send(_ element: Element) {
        for reader in readers.withLock({ Array($0.values) }) { reader.yield(element) }
    }
}
