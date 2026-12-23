import DeviceActivity
import SwiftUI

/**
 * Privacy-preserving DeviceActivityReportExtension scene for iPhone.
 * Apple executes this extension in an isolated sandbox process so actual
 * Screen Time totals are rendered natively without leaving the device.
 */
@available(iOS 16.0, *)
struct PathDailyAverageReport: DeviceActivityReportScene {
    let context: DeviceActivityReport.Context = .init("PathSevenDayAverage")
    let content: (DailyAverageSummary) -> PathDailyAverageView

    func makeConfiguration(
        representing data: DeviceActivityResults<DeviceActivityData>
    ) async -> DailyAverageSummary {
        var totalSeconds: TimeInterval = 0
        var measuredDays = 0

        for await item in data {
            for await segment in item.activitySegments {
                if segment.totalActivityDuration > 0 {
                    totalSeconds += segment.totalActivityDuration
                    measuredDays += 1
                }
            }
        }

        let divisor = max(1, min(7, measuredDays))
        let averageMinutes = measuredDays > 0
            ? Int((totalSeconds / 60.0 / Double(divisor)).rounded())
            : nil

        return DailyAverageSummary(
            averageMinutes: averageMinutes,
            periodLabel: divisor >= 7 ? "Previous 7 days" : "Last \(divisor) days"
        )
    }
}

struct DailyAverageSummary {
    let averageMinutes: Int?
    let periodLabel: String
}

struct PathDailyAverageView: View {
    let summary: DailyAverageSummary

    var body: some View {
        VStack(spacing: 12) {
            Text(summary.periodLabel)
                .font(.caption)
                .foregroundColor(Color(white: 0.64))

            if let minutes = summary.averageMinutes {
                Text(formatDuration(minutes))
                    .font(.system(size: 40, weight: .bold))
                    .foregroundColor(Color(red: 1.0, green: 0.84, blue: 0.0))
            } else {
                Text("Not enough activity data yet")
                    .font(.subheadline)
                    .foregroundColor(.white)
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(Color(red: 0.03, green: 0.03, blue: 0.03))
    }

    private func formatDuration(_ totalMinutes: Int) -> String {
        let hours = totalMinutes / 60
        let mins = totalMinutes % 60
        if hours == 0 { return "\(mins) minutes" }
        if mins == 0 { return "\(hours) \(hours == 1 ? "hour" : "hours")" }
        return "\(hours) \(hours == 1 ? "hour" : "hours") \(mins) min"
    }
}
