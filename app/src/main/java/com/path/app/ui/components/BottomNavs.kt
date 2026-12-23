package com.path.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.path.app.domain.i18n.tx
import com.path.app.domain.model.AppLanguage
import com.path.app.domain.model.ParentNavTab
import com.path.app.domain.model.StudentNavTab
import com.path.app.domain.model.TeacherNavTab
import com.path.app.ui.theme.PathPalette
import com.path.app.ui.theme.PathThemeTokens

@Composable
private fun NavTabItem(
    label: String,
    icon: ImageVector,
    active: Boolean,
    badgeCount: Int = 0,
    testTag: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = PathThemeTokens.colors
    val tint = if (active) colors.primaryText else PathPalette.NavInactive
    Column(
        modifier = modifier
            .heightIn(min = 54.dp)
            .clip(RoundedCornerShape(12.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 4.dp, vertical = 6.dp)
            .testTag(testTag),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Box {
            Icon(
                imageVector = icon,
                contentDescription = label,
                tint = tint,
                modifier = Modifier.size(22.dp),
            )
            if (badgeCount > 0) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = 8.dp, y = (-4).dp)
                        .sizeIn(minWidth = 16.dp, minHeight = 16.dp)
                        .clip(CircleShape)
                        .background(PathPalette.Yellow)
                        .padding(horizontal = 4.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = if (badgeCount > 99) "99+" else "$badgeCount",
                        color = PathPalette.Black,
                        fontSize = 9.sp,
                        fontWeight = FontWeight.Black,
                    )
                }
            }
        }
        Spacer(Modifier.height(3.dp))
        Text(
            text = label,
            color = tint,
            fontSize = 10.5.sp,
            fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
fun StudentBottomNavBar(
    activeTab: StudentNavTab,
    lang: AppLanguage,
    onSelect: (StudentNavTab) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = PathThemeTokens.colors
    Box(
        modifier = modifier
            .fillMaxWidth()
            .background(colors.navSurface)
            .border(width = 1.dp, color = colors.borderNav)
            .navigationBarsPadding(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(68.dp)
                .padding(horizontal = 6.dp),
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.SpaceEvenly,
        ) {
            NavTabItem(
                label = lang.tx("Home", "الرئيسية", "Accueil"),
                icon = Icons.Default.Home,
                active = activeTab == StudentNavTab.HOME,
                testTag = "nav_student_home",
                onClick = { onSelect(StudentNavTab.HOME) },
                modifier = Modifier.weight(1f),
            )
            NavTabItem(
                label = lang.tx("Insights", "الإحصاءات", "Stats"),
                icon = Icons.Default.BarChart,
                active = activeTab == StudentNavTab.INSIGHTS,
                testTag = "nav_student_insights",
                onClick = { onSelect(StudentNavTab.INSIGHTS) },
                modifier = Modifier.weight(1f),
            )
            // Exact center slot dedicated to PATH Lock floating button
            Box(
                modifier = Modifier.weight(1.1f).fillMaxHeight(),
                contentAlignment = Alignment.BottomCenter,
            ) {
                PathLockButton(
                    selected = activeTab == StudentNavTab.LOCK,
                    onClick = { onSelect(StudentNavTab.LOCK) },
                )
            }
            NavTabItem(
                label = lang.tx("Community", "المجتمع", "Groupe"),
                icon = Icons.Default.Groups,
                active = activeTab == StudentNavTab.GROUPS,
                testTag = "nav_student_groups",
                onClick = { onSelect(StudentNavTab.GROUPS) },
                modifier = Modifier.weight(1f),
            )
            NavTabItem(
                label = lang.tx("Profile", "حسابي", "Profil"),
                icon = Icons.Default.Person,
                active = activeTab == StudentNavTab.PROFILE,
                testTag = "nav_student_profile",
                onClick = { onSelect(StudentNavTab.PROFILE) },
                modifier = Modifier.weight(1f),
            )
        }
    }
}

@Composable
fun TeacherBottomNavBar(
    activeTab: TeacherNavTab,
    lang: AppLanguage,
    onSelect: (TeacherNavTab) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = PathThemeTokens.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .background(colors.navSurface)
            .border(width = 1.dp, color = colors.borderNav)
            .navigationBarsPadding()
            .height(66.dp)
            .padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        NavTabItem(lang.tx("Home", "الرئيسية", "Accueil"), Icons.Default.Home, activeTab == TeacherNavTab.HOME, testTag = "nav_teacher_home", onClick = { onSelect(TeacherNavTab.HOME) }, modifier = Modifier.weight(1f))
        NavTabItem(lang.tx("Classes", "الفصول", "Classes"), Icons.Default.School, activeTab == TeacherNavTab.CLASSES, testTag = "nav_teacher_classes", onClick = { onSelect(TeacherNavTab.CLASSES) }, modifier = Modifier.weight(1f))
        NavTabItem(lang.tx("Assignments", "الواجبات", "Devoirs"), Icons.Default.Assignment, activeTab == TeacherNavTab.ASSIGNMENTS, testTag = "nav_teacher_assignments", onClick = { onSelect(TeacherNavTab.ASSIGNMENTS) }, modifier = Modifier.weight(1f))
        NavTabItem(lang.tx("Profile", "حسابي", "Profil"), Icons.Default.Person, activeTab == TeacherNavTab.PROFILE, testTag = "nav_teacher_profile", onClick = { onSelect(TeacherNavTab.PROFILE) }, modifier = Modifier.weight(1f))
    }
}

@Composable
fun ParentBottomNavBar(
    activeTab: ParentNavTab,
    unreadCount: Int,
    lang: AppLanguage,
    onSelect: (ParentNavTab) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = PathThemeTokens.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .background(colors.navSurface)
            .border(width = 1.dp, color = colors.borderNav)
            .navigationBarsPadding()
            .height(64.dp)
            .padding(horizontal = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        NavTabItem(lang.tx("Home", "الرئيسية", "Accueil"), Icons.Default.Home, activeTab == ParentNavTab.HOME, testTag = "nav_parent_home", onClick = { onSelect(ParentNavTab.HOME) }, modifier = Modifier.weight(1f))
        NavTabItem(lang.tx("Children", "الأبناء", "Enfants"), Icons.Default.Groups, activeTab == ParentNavTab.CHILDREN, testTag = "nav_parent_children", onClick = { onSelect(ParentNavTab.CHILDREN) }, modifier = Modifier.weight(1f))
        NavTabItem(lang.tx("Progress", "التقدم", "Progrès"), Icons.Default.TrendingUp, activeTab == ParentNavTab.PROGRESS, testTag = "nav_parent_progress", onClick = { onSelect(ParentNavTab.PROGRESS) }, modifier = Modifier.weight(1f))
        NavTabItem(lang.tx("Alerts", "التنبيهات", "Alertes"), Icons.Default.Notifications, activeTab == ParentNavTab.NOTIFICATIONS, badgeCount = unreadCount, testTag = "nav_parent_notifications", onClick = { onSelect(ParentNavTab.NOTIFICATIONS) }, modifier = Modifier.weight(1f))
        NavTabItem(lang.tx("Profile", "حسابي", "Profil"), Icons.Default.Person, activeTab == ParentNavTab.PROFILE, testTag = "nav_parent_profile", onClick = { onSelect(ParentNavTab.PROFILE) }, modifier = Modifier.weight(1f))
    }
}
