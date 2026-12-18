import AppKit

guard CommandLine.arguments.count == 2,
      let image = NSImage(contentsOfFile: CommandLine.arguments[1]) else {
    exit(2)
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)

let alert = NSAlert()
alert.messageText = "Капча HH"
alert.informativeText = "Введите слова с картинки через пробел."
alert.addButton(withTitle: "Отправить")
alert.addButton(withTitle: "Обновить")
alert.addButton(withTitle: "Отмена").keyEquivalent = "\u{1b}"

let width: CGFloat = 440
let imageHeight = min(220, width * image.size.height / max(1, image.size.width))
let panel = NSView(frame: NSRect(x: 0, y: 0, width: width, height: imageHeight + 42))
let picture = NSImageView(frame: NSRect(x: 0, y: 42, width: width, height: imageHeight))
picture.image = image
picture.imageScaling = .scaleProportionallyUpOrDown
panel.addSubview(picture)

let answer = NSTextField(frame: NSRect(x: 0, y: 0, width: width, height: 28))
answer.placeholderString = "Ответ"
panel.addSubview(answer)
alert.accessoryView = panel
alert.window.initialFirstResponder = answer
app.activate(ignoringOtherApps: true)

switch alert.runModal() {
case .alertFirstButtonReturn: print(answer.stringValue)
case .alertSecondButtonReturn: exit(3)
default: exit(1)
}
