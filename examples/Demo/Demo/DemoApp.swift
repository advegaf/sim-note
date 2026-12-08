import SwiftUI
#if DEBUG && canImport(SimNote)
import SimNote
#endif

@main
struct DemoApp: App {
    init() {
        #if DEBUG && canImport(SimNote)
        SimNote.start()
        #endif
    }

    var body: some Scene {
        WindowGroup { OrderView() }
    }
}

struct Drink: Identifiable {
    let id: String
    let name: String
    let detail: String
    let price: String
    let symbol: String
}

struct OrderView: View {
    @State private var count = 2
    @State private var confirming = false

    private let drinks = [
        Drink(id: "flat-white", name: "Flat White", detail: "Double shot, oat milk", price: "$4.50", symbol: "cup.and.saucer.fill"),
        Drink(id: "cold-brew", name: "Cold Brew", detail: "Steeped 18 hours", price: "$5.00", symbol: "takeoutbag.and.cup.and.straw.fill"),
        Drink(id: "matcha", name: "Matcha Latte", detail: "Ceremonial grade", price: "$5.75", symbol: "leaf.fill"),
        Drink(id: "cortado", name: "Cortado", detail: "Equal parts", price: "$4.00", symbol: "mug.fill"),
    ]

    var body: some View {
        NavigationStack {
            List {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Good Morning")
                            .font(.largeTitle.bold())
                            .accessibilityAddTraits(.isHeader)
                            .accessibilityIdentifier("order.greeting")
                        Text("Pickup at Harbor Street in 8 minutes")
                            .foregroundStyle(.secondary)
                            .accessibilityIdentifier("order.pickup")
                    }
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 8, leading: 4, bottom: 8, trailing: 4))
                }
                Section("Menu") {
                    ForEach(drinks) { drink in
                        HStack(spacing: 14) {
                            Image(systemName: drink.symbol)
                                .font(.title3)
                                .frame(width: 36, height: 36)
                                .foregroundStyle(.orange)
                                .accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(drink.name).font(.headline)
                                Text(drink.detail).font(.subheadline).foregroundStyle(.secondary)
                            }
                            Spacer()
                            Text(drink.price).monospacedDigit()
                        }
                        .padding(.vertical, 4)
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("menu.\(drink.id)")
                    }
                }
                Section("Your Order") {
                    Stepper("Flat White, \(count)", value: $count, in: 1...9)
                        .accessibilityIdentifier("order.count")
                    LabeledContent("Total", value: String(format: "$%.2f", Double(count) * 4.5))
                        .accessibilityIdentifier("order.total")
                }
            }
            .navigationTitle("Order")
            .navigationBarTitleDisplayMode(.inline)
            .safeAreaInset(edge: .bottom) {
                Button {
                    confirming = true
                } label: {
                    Text("Place Order").font(.headline).frame(maxWidth: .infinity).padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
                .tint(.orange)
                .padding(.horizontal, 20)
                .padding(.bottom, 8)
                .accessibilityIdentifier("order.place")
            }
            .alert("Place This Order?", isPresented: $confirming) {
                Button("Cancel", role: .cancel) {}
                Button("Place Order") {}
            } message: {
                Text("Your card is charged when the order is ready.")
            }
        }
    }
}
